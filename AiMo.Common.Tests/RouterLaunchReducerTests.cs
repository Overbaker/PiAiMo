// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using AiMo.Common.Router;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 归约器的属性测试。要害只有一条：**事件到达顺序不得改变结论**。
    ///
    /// 现实里这些事件的顺序是不受控的 —— 异步输出回调与进程终止事件之间没有先后保证，
    /// 两条流之间也没有全局顺序。如果结论依赖交错，同一次启动会跑出两种结果，
    /// 而这种 bug 在真机上几乎抓不住。
    /// </summary>
    public class RouterLaunchReducerTests
    {
        enum LatchEvent { Exited, StdoutEof, StderrEof, StartFailed, TimedOut }

        static void Apply(RouterLaunchReducer reducer, LatchEvent latch, int exitCode)
        {
            switch (latch)
            {
                case LatchEvent.Exited: reducer.ObserveExited(exitCode); break;
                case LatchEvent.StdoutEof: reducer.ObserveStdoutEof(); break;
                case LatchEvent.StderrEof: reducer.ObserveStderrEof(); break;
                case LatchEvent.StartFailed: reducer.ObserveStartFailed(); break;
                case LatchEvent.TimedOut: reducer.ObserveTimedOut(); break;
            }
        }

        static IEnumerable<IReadOnlyList<T>> Permutations<T>(IReadOnlyList<T> items)
        {
            if (items.Count <= 1)
            {
                yield return items;
                yield break;
            }
            for (int i = 0; i < items.Count; i++)
            {
                T head = items[i];
                var rest = items.Where((_, index) => index != i).ToList();
                foreach (IReadOnlyList<T> tail in Permutations(rest))
                {
                    yield return new[] { head }.Concat(tail).ToList();
                }
            }
        }

        /// <summary>
        /// P10 事件交错不变性：任意排列这些锁存事件，最终判定恒相同。
        /// 5 个事件共 120 种排列，全部枚举。
        /// </summary>
        [Theory]
        [InlineData(0, false)]
        [InlineData(1, false)]
        [InlineData(2, false)]
        [InlineData(0, true)]
        [InlineData(1, true)]
        public void P10_VerdictIsIndependentOfLatchEventOrder(int exitCode, bool pipeExistsAtEnd)
        {
            var events = (LatchEvent[])Enum.GetValues(typeof(LatchEvent));
            RouterLaunchVerdict? expected = null;

            foreach (IReadOnlyList<LatchEvent> order in Permutations(events))
            {
                var reducer = new RouterLaunchReducer();
                reducer.ObservePipeBeforeStart(false);
                reducer.ObserveChildStarted();
                foreach (LatchEvent latch in order) Apply(reducer, latch, exitCode);
                reducer.ObservePipe(pipeExistsAtEnd);

                RouterLaunchVerdict verdict = reducer.Decide();
                expected ??= verdict;
                Assert.Equal(expected, verdict);
            }
        }

        /// <summary>
        /// P11 管道探测取最新值，不锁存。
        ///
        /// 管道会消失 —— 监听池停手、进程被杀，都会让它没。若把「见过一次」当成「一直在」，
        /// 失聪就会被永久报成健康，而那正是最难查的故障。
        /// </summary>
        [Fact]
        public void P11_PipeProbeIsLastWriteWinsNotLatched()
        {
            var reducer = new RouterLaunchReducer();
            reducer.ObservePipeBeforeStart(false);
            reducer.ObserveChildStarted();
            reducer.ObservePipe(true);
            Assert.Equal(RouterLaunchState.ListeningOwned, reducer.Decide().State);

            reducer.ObservePipe(false);
            Assert.NotEqual(RouterLaunchState.ListeningOwned, reducer.Decide().State);
        }

        /// <summary>
        /// P12 启动前已有管道 ⇒ 恒判为他人托管，且没有任何失败归因。
        /// 这一路是「不起子进程」那条路径的结论，它不该带着失败的味道。
        /// </summary>
        [Fact]
        public void P12_PreexistingPipeYieldsForeignWithoutFailure()
        {
            var reducer = new RouterLaunchReducer();
            reducer.ObservePipeBeforeStart(true);

            RouterLaunchVerdict verdict = reducer.Decide();
            Assert.Equal(RouterLaunchState.ListeningForeign, verdict.State);
            Assert.Equal(RouterLaunchFailure.None, verdict.Failure);
        }

        /// <summary>
        /// P13 exe 缺失时不该有退出码 —— 我们根本没起进程。
        /// 快照里 <c>ExitCode</c> 保持 null，让「没起过」与「起了并成功退出 0」不会撞在一起。
        /// </summary>
        [Fact]
        public void P13_MissingExeLeavesTheExitCodeUnset()
        {
            var reducer = new RouterLaunchReducer();
            reducer.ObservePipeBeforeStart(false);
            reducer.ObserveExeMissing();

            RouterLaunchObservations snapshot = reducer.Snapshot();
            Assert.Null(snapshot.ExitCode);

            RouterLaunchVerdict verdict = reducer.Decide();
            Assert.Equal(RouterLaunchState.Failed, verdict.State);
            Assert.Equal(RouterLaunchFailure.ExeMissing, verdict.Failure);
        }

        /// <summary>
        /// P15 启动前探测是单次赋值。
        /// 否则一次误调用 <c>ObservePipeBeforeStart(false)</c> 就能把「别人已在跑」擦掉，
        /// 判定随即宣称自有，而监督者关窗时会去 kill 那个不属于它的 router。
        /// </summary>
        [Fact]
        public void P15_ThePriorProbeCannotBeOverwritten()
        {
            var reducer = new RouterLaunchReducer();
            reducer.ObservePipeBeforeStart(true);
            reducer.ObservePipeBeforeStart(false);
            reducer.ObserveChildStarted();
            reducer.ObservePipe(true);

            Assert.Equal(RouterLaunchState.ListeningForeign, reducer.Decide().State);
        }

        /// <summary>
        /// P16 退出码是单次赋值。重复投递终止事件不得把崩溃改写成正常收尾。
        /// </summary>
        [Fact]
        public void P16_TheExitCodeCannotBeOverwritten()
        {
            var reducer = new RouterLaunchReducer();
            reducer.ObservePipeBeforeStart(false);
            reducer.ObserveChildStarted();
            reducer.ObserveExited(1);
            reducer.ObserveExited(0);
            reducer.ObserveStdoutEof();
            reducer.ObserveStderrEof();

            RouterLaunchVerdict verdict = reducer.Decide();
            Assert.Equal(RouterLaunchState.Failed, verdict.State);
            Assert.Equal(RouterLaunchFailure.ExitedWithCode, verdict.Failure);
        }

        /// <summary>
        /// P17 没做过启动前探测时，不得宣称自有 —— 快照里该字段是 null 而不是 false。
        /// </summary>
        [Fact]
        public void P17_AFreshReducerHasNotProbedYet()
        {
            var reducer = new RouterLaunchReducer();
            reducer.ObserveChildStarted();
            reducer.ObservePipe(true);

            Assert.Null(reducer.Snapshot().PipeExistedBeforeStart);
            Assert.NotEqual(RouterLaunchState.ListeningOwned, reducer.Decide().State);
        }

        /// <summary>
        /// P14 已退出但输出未收全时不下结论。
        /// 急着判会丢掉最后一行诊断，而那一行往往正是失败原因。
        /// </summary>
        [Fact]
        public void P14_ExitWithoutEofIsStillInconclusive()
        {
            var reducer = new RouterLaunchReducer();
            reducer.ObservePipeBeforeStart(false);
            reducer.ObserveChildStarted();
            reducer.ObserveExited(1);
            reducer.ObserveStdoutEof();

            Assert.Equal(RouterLaunchState.Starting, reducer.Decide().State);

            reducer.ObserveStderrEof();
            Assert.Equal(RouterLaunchState.Failed, reducer.Decide().State);
        }
    }
}
