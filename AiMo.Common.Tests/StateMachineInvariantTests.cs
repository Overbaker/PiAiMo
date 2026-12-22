// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using Xunit;
using AiMo.Common.Execution;

namespace AiMo.Common.Tests
{
    /// <summary>非-Compiling 必经态状态机不变量。</summary>
    public class StateMachineInvariantTests
    {
        [Fact]
        public void NoCompilingStatusExists()
        {
            Assert.DoesNotContain("Compiling", Enum.GetNames<ExecutionStatus>());
        }

        [Fact]
        public void ActiveOrderIsCanonicalNonTerminalSequence()
        {
            Assert.Equal(
                new[]
                {
                    ExecutionStatus.Created,
                    ExecutionStatus.Validating,
                    ExecutionStatus.AcquiringTarget,
                    ExecutionStatus.Queued,
                    ExecutionStatus.Running,
                    ExecutionStatus.Finalizing,
                },
                ExecutionStateMachine.ActiveOrder.ToArray());
        }

        [Fact]
        public void ActiveStates_OnlyStepForwardAmongThemselves()
        {
            var order = ExecutionStateMachine.ActiveOrder;
            for (int i = 0; i < order.Count; i++)
            {
                for (int j = 0; j < order.Count; j++)
                {
                    bool expected = j == i + 1;
                    Assert.Equal(expected, ExecutionStateMachine.CanTransition(order[i], order[j]));
                }
            }
        }

        [Fact]
        public void SucceededOnlyReachableFromFinalizing()
        {
            foreach (ExecutionStatus from in Enum.GetValues<ExecutionStatus>())
            {
                Assert.Equal(
                    from == ExecutionStatus.Finalizing,
                    ExecutionStateMachine.CanTransition(from, ExecutionStatus.Succeeded));
            }
        }

        [Fact]
        public void FaultTerminalsReachableFromEveryActiveState()
        {
            foreach (ExecutionStatus from in ExecutionStateMachine.ActiveOrder)
            {
                Assert.True(ExecutionStateMachine.CanTransition(from, ExecutionStatus.Failed));
                Assert.True(ExecutionStateMachine.CanTransition(from, ExecutionStatus.Cancelled));
                Assert.True(ExecutionStateMachine.CanTransition(from, ExecutionStatus.TimedOut));
            }
        }

        [Fact]
        public void UndefinedSourceState_CannotTransition()
        {
            var undefined = (ExecutionStatus)99;
            Assert.False(ExecutionStateMachine.IsTerminal(undefined));
            foreach (ExecutionStatus to in Enum.GetValues<ExecutionStatus>())
            {
                Assert.False(ExecutionStateMachine.CanTransition(undefined, to), $"99 -> {to}");
            }
        }

        /// <summary>
        /// PBT **P9 InputRequired 不可逆**。它是终态但不进活动序 —— 因此"活动态只沿主序前进一步"
        /// 这条不变量不因它而破。<see cref="TerminalStatesAreIrreversible"/> 已经覆盖了它的无出边性。
        /// </summary>
        [Fact]
        public void InputRequired_IsTerminalButNotInTheActiveOrder()
        {
            Assert.True(ExecutionStateMachine.IsTerminal(ExecutionStatus.InputRequired));
            Assert.DoesNotContain(ExecutionStatus.InputRequired, ExecutionStateMachine.ActiveOrder);
        }

        /// <summary>
        /// 只有真的跑起来的操作才谈得上"缺一个输入"。校验与取目标阶段缺参数是 InvalidRequest,
        /// 那时 preflight 还没跑过,没人知道该问什么。
        /// </summary>
        [Fact]
        public void InputRequired_OnlyReachableFromRunning()
        {
            foreach (ExecutionStatus from in Enum.GetValues<ExecutionStatus>())
            {
                Assert.Equal(
                    from == ExecutionStatus.Running,
                    ExecutionStateMachine.CanTransition(from, ExecutionStatus.InputRequired));
            }
        }

        /// <summary>
        /// PBT **P10 终态错误码分野**的状态机侧:四个故障终态与 InputRequired 必须泾渭分明,
        /// 否则一份"要求补输入"的报告会带着错误码流到调用方,被当成失败处理。
        /// </summary>
        [Fact]
        public void FaultTerminals_ExcludeSucceededAndInputRequired()
        {
            foreach (ExecutionStatus status in Enum.GetValues<ExecutionStatus>())
            {
                bool expected = status == ExecutionStatus.Failed
                    || status == ExecutionStatus.Cancelled
                    || status == ExecutionStatus.TimedOut;
                Assert.Equal(expected, ExecutionStateMachine.IsFaultTerminal(status));
            }
        }

        [Fact]
        public void TerminalStatesAreIrreversible()
        {
            ExecutionStatus[] all = Enum.GetValues<ExecutionStatus>();
            foreach (ExecutionStatus from in all.Where(ExecutionStateMachine.IsTerminal))
            {
                foreach (ExecutionStatus to in all)
                {
                    Assert.False(ExecutionStateMachine.CanTransition(from, to), $"{from} -> {to}");
                }
            }
        }
    }
}
