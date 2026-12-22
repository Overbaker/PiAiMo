// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Rhino.Pipeline;
using Xunit;

namespace AiMo.Concurrency.Tests
{
    /// <summary>
    /// 准入的**行为**覆盖(task 8.1e)。既有测试分别验了闩与规则,但没有一条把它们按真实调用序
    /// 串起来跑 —— 而缺陷恰恰出在接缝上(武装窗口的位置、认领后 lastClaimed 的更新时机)。
    ///
    /// 这里模拟执行侧的真实序列:解析目标 → 武装 → 触发命令 → 回调 → 关窗,
    /// 断言「只有解析出的那个文档能到达 RunCurrent」。RhinoCommon 不参与,故可在本机跑。
    /// </summary>
    public class CommandAdmissionBehaviourTests
    {
        /// <summary>把执行侧与命令回调的接线复刻一遍:这是被测的行为,不是被测的实现。</summary>
        sealed class Host
        {
            readonly RunCommandArming arming = new RunCommandArming();
            uint lastClaimed;

            public bool RunInFlight { get; set; }

            /// <summary>执行侧:在 ExecuteCommand(targetDoc) 前武装、finally 关窗。</summary>
            public CommandCallbackAdmission ExecuteOn(uint targetDocument, uint documentRhinoGivesTheCallback)
            {
                RunInFlight = true;
                arming.Arm(targetDocument);
                try
                {
                    return Callback(documentRhinoGivesTheCallback);
                }
                finally
                {
                    arming.Disarm();
                    RunInFlight = false;
                }
            }

            /// <summary>命令回调:唯一准入判据。</summary>
            public CommandCallbackAdmission Callback(uint callbackDocument)
            {
                bool claimed = arming.TryClaim(callbackDocument);
                CommandCallbackAdmission admission = CommandCallbackPolicy.Decide(
                    RunInFlight, claimed, callbackDocument, lastClaimed);
                if (admission == CommandCallbackAdmission.Claimed)
                {
                    lastClaimed = callbackDocument;
                }
                return admission;
            }
        }

        [Fact]
        public void Only_the_resolved_document_reaches_the_run()
        {
            var host = new Host();

            Assert.Equal(CommandCallbackAdmission.Claimed, host.ExecuteOn(targetDocument: 7, documentRhinoGivesTheCallback: 7));
        }

        [Fact]
        public void A_callback_on_another_document_never_reaches_the_run()
        {
            var host = new Host();

            // 用户在执行途中切到文档 9:回调落在 9 上,不得被当作本 run 的执行。
            Assert.Equal(CommandCallbackAdmission.Rejected, host.ExecuteOn(targetDocument: 7, documentRhinoGivesTheCallback: 9));
        }

        [Fact]
        public void An_interactive_rerun_cannot_steal_an_in_flight_run()
        {
            var host = new Host { RunInFlight = true };

            // run 在飞但未武装(命令还没发出去):LinkSelect 的重跑此刻抢不到。
            Assert.Equal(CommandCallbackAdmission.Rejected, host.Callback(7));
        }

        [Fact]
        public void After_a_run_only_the_last_claimed_document_may_rerun()
        {
            var host = new Host();
            host.ExecuteOn(targetDocument: 7, documentRhinoGivesTheCallback: 7);

            Assert.Equal(CommandCallbackAdmission.InteractiveRerun, host.Callback(7));
            Assert.Equal(CommandCallbackAdmission.Rejected, host.Callback(9));
        }

        [Fact]
        public void Without_any_prior_run_no_callback_is_admitted()
        {
            // 命令是 Hidden 但仍可被键入或被别的插件调起 —— 没有被认领过的目标,就不许在任何文档上跑。
            Assert.Equal(CommandCallbackAdmission.Rejected, new Host().Callback(7));
        }

        [Fact]
        public void The_arming_window_admits_exactly_one_callback()
        {
            var host = new Host();
            host.ExecuteOn(targetDocument: 7, documentRhinoGivesTheCallback: 7);

            // 第二次回调不能再被认领成"本 run 的执行"(窗口已关),只能是重跑。
            Assert.Equal(CommandCallbackAdmission.InteractiveRerun, host.Callback(7));
        }
    }
}
