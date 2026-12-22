// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using CsCheck;
using Xunit;
using AiMo.Common.Execution;
using AiMo.Common.Transport;

namespace AiMo.Common.Tests
{
    /// <summary>终态一致性:Success 当且仅当 Status==Succeeded,矛盾报告不可构造。</summary>
    public class TerminalStateConsistencyTests
    {
        [Fact]
        public void Success_IsExactlyStatusSucceeded() =>
            Generators.Statuses.Sample(status =>
            {
                var report = new ExecutionReport { Status = status };
                Assert.Equal(status == ExecutionStatus.Succeeded, report.Success);
            }, iter: 200);

        /// <summary>
        /// 故障工厂只接受**故障终态**。InputRequired 也是终态,但它的 ErrorCode 恒空 ——
        /// 从这里构造出来的必然是一份自相矛盾的报告(既"要求补输入"又带着错误码)。
        /// </summary>
        [Fact]
        public void FaultFactory_AcceptsOnlyFaultTerminals() =>
            Generators.Statuses.Sample(status =>
            {
                if (ExecutionStateMachine.IsFaultTerminal(status))
                {
                    ExecutionReport report = ExecutionReport.Fault(Guid.NewGuid(), status, "RuntimeFailed", "boom");
                    Assert.False(report.Success);
                    Assert.Equal(status, report.Status);
                    Assert.Equal("RuntimeFailed", report.ErrorCode);
                }
                else
                {
                    Assert.Throws<ArgumentException>(() => ExecutionReport.Fault(Guid.NewGuid(), status, "X"));
                }
            }, iter: 200);

        /// <summary>
        /// PBT **P10**:InputRequired 是终态却不是失败 —— 错误码恒空、Success 为 false。
        /// 调用方据此把它与四个故障终态区分开:它要的是一次带答案的重试,不是错误处理。
        /// </summary>
        [Fact]
        public void InputRequired_IsTerminalButNotAFault()
        {
            var report = new ExecutionReport { Status = ExecutionStatus.InputRequired };

            Assert.True(ExecutionStateMachine.IsTerminal(report.Status));
            Assert.False(ExecutionStateMachine.IsFaultTerminal(report.Status));
            Assert.False(report.Success);
            Assert.Equal("", report.ErrorCode);
            Assert.Throws<ArgumentException>(() =>
                ExecutionReport.Fault(Guid.NewGuid(), ExecutionStatus.InputRequired, "RuntimeFailed"));
        }

        /// <summary>
        /// 终态校验必须按**故障与否**分野,而不是按"是不是 Succeeded"。
        /// 后者会要求 InputRequired 带一个它本就不该有的错误码,于是一份形状正确的报告在发布边界被判非法。
        /// </summary>
        [Fact]
        public void IsValidTerminal_SplitsOnFaultNotOnSucceeded() =>
            Generators.Statuses.Sample(status =>
            {
                if (!ExecutionStateMachine.IsTerminal(status)) return;

                ExecutionReport clean = TerminalReport(status);
                ExecutionReport coded = TerminalReport(status);
                coded.ErrorCode = "RuntimeFailed";

                bool fault = ExecutionStateMachine.IsFaultTerminal(status);
                Assert.Equal(!fault, clean.IsValidTerminal(out _));
                Assert.Equal(fault, coded.IsValidTerminal(out _));
            }, iter: 200);

        /// <summary>
        /// 上一条从 <see cref="ExecutionStateMachine.IsFaultTerminal"/> 推导期望值,而
        /// <see cref="ExecutionReport.IsValidTerminal"/> 用的正是同一个判定 —— 于是一处分类错误两边一起错、测试照样绿。
        /// 这里把分类**硬编码**成一张表,给它一个独立的锚。改动枚举时这张表必须手动更新,那是刻意的。
        /// </summary>
        [Theory]
        [InlineData(ExecutionStatus.Created, false, false)]
        [InlineData(ExecutionStatus.Validating, false, false)]
        [InlineData(ExecutionStatus.AcquiringTarget, false, false)]
        [InlineData(ExecutionStatus.Queued, false, false)]
        [InlineData(ExecutionStatus.Running, false, false)]
        [InlineData(ExecutionStatus.Finalizing, false, false)]
        [InlineData(ExecutionStatus.Succeeded, true, false)]
        [InlineData(ExecutionStatus.Failed, true, true)]
        [InlineData(ExecutionStatus.Cancelled, true, true)]
        [InlineData(ExecutionStatus.TimedOut, true, true)]
        [InlineData(ExecutionStatus.InputRequired, true, false)]
        public void TerminalClassification_MatchesAHardCodedTable(
            ExecutionStatus status, bool terminal, bool requiresErrorCode)
        {
            Assert.Equal(terminal, ExecutionStateMachine.IsTerminal(status));
            Assert.Equal(requiresErrorCode, ExecutionStateMachine.IsFaultTerminal(status));

            if (!terminal) return;

            ExecutionReport coded = TerminalReport(status);
            coded.ErrorCode = "RuntimeFailed";

            Assert.Equal(!requiresErrorCode, TerminalReport(status).IsValidTerminal(out _));
            Assert.Equal(requiresErrorCode, coded.IsValidTerminal(out _));
        }

        /// <summary>
        /// 一份形状**本该合法**的终态报告。
        ///
        /// `InputRequired` 另外要求带一份提问 —— 没有提问的它是个死局:终态、资源已释放,
        /// 而调用方拿不到任何据以继续的东西。这两条测试盯的是错误码分野,不该被那条不变量绊倒,
        /// 所以在这里补齐,而不是在被测方法里给它开例外。
        /// </summary>
        static ExecutionReport TerminalReport(ExecutionStatus status)
        {
            var report = new ExecutionReport { Status = status };
            if (status == ExecutionStatus.InputRequired)
            {
                report.InputRequest = new InputRequest { InputRequestId = Guid.NewGuid() };
            }
            return report;
        }

        [Fact]
        public void HardCodedTable_CoversEveryStatus()
        {
            // 新增枚举值时这条会红,提醒上面那张表必须一起更新 —— 否则新状态会静默地不被任何锚约束。
            Assert.Equal(11, Enum.GetValues<ExecutionStatus>().Length);
        }

        [Fact]
        public void SuccessInvariant_SurvivesRoundtrip() =>
            Generators.ExecutionReports.Sample(report =>
            {
                ExecutionReport back = ControlJson.Deserialize<ExecutionReport>(ControlJson.Serialize(report))!;
                Assert.Equal(back.Status == ExecutionStatus.Succeeded, back.Success);
                Assert.Equal(report.Status, back.Status);
            }, iter: 300);

        [Fact]
        public void SucceededFactory_ProducesSuccess()
        {
            ExecutionReport report = ExecutionReport.Succeeded(Guid.NewGuid());
            Assert.True(report.Success);
            Assert.Equal(ExecutionStatus.Succeeded, report.Status);
            Assert.Equal("", report.ErrorCode);
        }

        [Fact]
        public void IsValidTerminal_EnforcesErrorCodeInvariants()
        {
            Assert.True(ExecutionReport.Succeeded(Guid.NewGuid()).IsValidTerminal(out _));
            Assert.True(ExecutionReport.Fault(Guid.NewGuid(), ExecutionStatus.Failed, "RuntimeFailed").IsValidTerminal(out _));

            // 成功带错码 → 无效
            Assert.False(new ExecutionReport { RunId = Guid.NewGuid(), Status = ExecutionStatus.Succeeded, ErrorCode = "X" }.IsValidTerminal(out _));
            // 非成功终态无码 → 无效
            Assert.False(new ExecutionReport { RunId = Guid.NewGuid(), Status = ExecutionStatus.Failed }.IsValidTerminal(out _));
            // 非终态 → 无效
            Assert.False(new ExecutionReport { RunId = Guid.NewGuid(), Status = ExecutionStatus.Running }.IsValidTerminal(out _));
        }
    }
}
