// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using CsCheck;
using Xunit;
using AiMo.Rhino.Pipeline;

namespace AiMo.Concurrency.Tests
{
    /// <summary>
    /// 命令回调准入规则的不变量(task 8.1b)。规则只有三条,但每一条放宽都对应一次「在错误文档上跑 AI 脚本」。
    /// </summary>
    public class CommandCallbackPolicyTests
    {
        [Fact]
        public void ClaimedCallback_IsAlwaysAdmittedAsTheRun()
        {
            // 认领成功即证明「武装窗口 + 文档相符」,再没有别的条件可以推翻它。
            (
                from callback in Gen.UInt
                from lastClaimed in Gen.UInt
                select (callback, lastClaimed)
            ).Sample(input =>
                CommandCallbackPolicy.Decide(true, true, input.callback, input.lastClaimed)
                    == CommandCallbackAdmission.Claimed,
                iter: 300);
        }

        [Fact]
        public void WhileARunIsInFlight_EveryUnclaimedCallback_IsRejected()
        {
            // 在飞期间的交互重跑会把共享脚本实例重定向、清预览、跑 Main —— 一律拒绝,不看文档。
            (
                from callback in Gen.UInt
                from lastClaimed in Gen.UInt
                select (callback, lastClaimed)
            ).Sample(input =>
                CommandCallbackPolicy.Decide(true, false, input.callback, input.lastClaimed)
                    == CommandCallbackAdmission.Rejected,
                iter: 300);
        }

        [Fact]
        public void WithNoRunInFlight_OnlyTheLastClaimedDocument_MayRerun()
        {
            (
                from callback in Gen.UInt
                from lastClaimed in Gen.UInt
                select (callback, lastClaimed)
            ).Sample(input =>
            {
                CommandCallbackAdmission admission =
                    CommandCallbackPolicy.Decide(false, false, input.callback, input.lastClaimed);

                bool sameKnownDocument = input.callback != 0 && input.callback == input.lastClaimed;
                return admission == (sameKnownDocument
                    ? CommandCallbackAdmission.InteractiveRerun
                    : CommandCallbackAdmission.Rejected);
            }, iter: 500);
        }

        [Fact]
        public void BeforeAnyRunHasClaimedATarget_NothingMayRerun()
        {
            // lastClaimed = 0(还没有任何 run 认领过目标)时,连"文档也未知"的回调都不能借 0 == 0 蒙混过关。
            Assert.Equal(
                CommandCallbackAdmission.Rejected,
                CommandCallbackPolicy.Decide(false, false, 0, 0));

            Gen.UInt.Sample(callback =>
                CommandCallbackPolicy.Decide(false, false, callback, 0) == CommandCallbackAdmission.Rejected,
                iter: 300);
        }

        [Fact]
        public void UnknownCallbackDocument_NeverReruns()
        {
            // 回调文档未知(序号 0)= 无从校验目标,fail-closed。
            Gen.UInt.Sample(lastClaimed =>
                CommandCallbackPolicy.Decide(false, false, 0, lastClaimed) == CommandCallbackAdmission.Rejected,
                iter: 300);
        }
    }
}
