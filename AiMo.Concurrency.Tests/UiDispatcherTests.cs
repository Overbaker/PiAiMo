// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using CsCheck;
using AiMo.Common.Threading;
using Xunit;
using AiMo.Common.Execution;
using AiMo.Grasshopper.Connector;

namespace AiMo.Concurrency.Tests
{
    /// <summary>
    /// 「GH 组件写全在 UI 线程」与「取消后迟到解算回调不污染新 run」的不变量测试。
    /// 用假 UI 线程(单一专用线程 + 队列)替代 Rhino/Grasshopper,使不变量可在本机验证。
    /// </summary>
    public class UiDispatcherTests
    {
        /// <summary>单线程消息泵:模拟 GH UI 线程,记录每次投递实际执行所在的线程。</summary>
        sealed class FakeUiThread : IDisposable
        {
            readonly BlockingCollection<Action> queue = new BlockingCollection<Action>();
            readonly Thread thread;

            public FakeUiThread()
            {
                thread = new Thread(Pump) { IsBackground = true, Name = "Fake GH UI" };
                thread.Start();
                Dispatcher = new UiDispatcher(
                    action => queue.Add(action),
                    () => Thread.CurrentThread.ManagedThreadId == thread.ManagedThreadId);
            }

            public IUiDispatcher Dispatcher { get; }

            public int UiThreadId => thread.ManagedThreadId;

            void Pump()
            {
                foreach (Action action in queue.GetConsumingEnumerable())
                {
                    action();
                }
            }

            public void Dispose()
            {
                queue.CompleteAdding();
                thread.Join(TimeSpan.FromSeconds(5));
                queue.Dispose();
            }
        }

        [Fact]
        public void Invoke_RunsEveryComponentWriteOnUiThread()
        {
            using (var ui = new FakeUiThread())
            {
                var observed = new ConcurrentBag<int>();

                // 从多个 pipe 工作线程并发提交组件写,任何一次落在非 UI 线程即证伪。
                Parallel.For(0, 64, _ =>
                    ui.Dispatcher.Invoke(() => observed.Add(Thread.CurrentThread.ManagedThreadId)));

                Assert.Equal(64, observed.Count);
                Assert.All(observed, id => Assert.Equal(ui.UiThreadId, id));
            }
        }

        [Fact]
        public void Invoke_OnUiThread_RunsInlineWithoutDeadlock()
        {
            using (var ui = new FakeUiThread())
            {
                int inner = 0;

                // UI 线程上的再次 Invoke 必须就地执行;若投递给自己再等待则此调用永不返回。
                ui.Dispatcher.Invoke(() =>
                {
                    Assert.True(ui.Dispatcher.IsOnUiThread);
                    ui.Dispatcher.Invoke(() => inner = Thread.CurrentThread.ManagedThreadId);
                });

                Assert.Equal(ui.UiThreadId, inner);
            }
        }

        [Fact]
        public void Invoke_PropagatesActionExceptionUnwrapped()
        {
            using (var ui = new FakeUiThread())
            {
                InvalidOperationException thrown = Assert.Throws<InvalidOperationException>(
                    () => ui.Dispatcher.Invoke(() => throw new InvalidOperationException("component write failed")));
                Assert.Equal("component write failed", thrown.Message);
            }
        }

        [Fact]
        public async Task InvokeAsync_AlreadyCancelled_DoesNotRunAction()
        {
            using (var ui = new FakeUiThread())
            using (var cancellation = new CancellationTokenSource())
            {
                cancellation.Cancel();
                bool ran = false;

                await Assert.ThrowsAnyAsync<OperationCanceledException>(
                    () => ui.Dispatcher.InvokeAsync(() => ran = true, cancellation.Token));

                Assert.False(ran);
            }
        }

        [Fact]
        public void IsHeld_AgreesWithTryAcquire_OnExpiredLease()
        {
            DateTimeOffset now = new DateTimeOffset(2026, 7, 25, 0, 0, 0, TimeSpan.Zero);
            var registry = new TargetLeaseRegistry(() => now);
            var key = new TargetKey(Guid.NewGuid(), Guid.NewGuid());
            var fence = new RunTerminationFence();

            Assert.True(registry.TryAcquire(key, Guid.NewGuid(), now.AddMinutes(5), fence, out _));
            Assert.True(registry.IsHeld(key));

            // 时钟不能证明宿主已停止：两个查询在生产者返回之前都继续判忙。
            now = now.AddMinutes(6);
            Assert.True(registry.IsHeld(key));
            Assert.False(registry.TryAcquire(key, Guid.NewGuid(), now.AddMinutes(5), new RunTerminationFence(), out _));
            fence.CompleteProducer();
            Assert.False(registry.IsHeld(key));
            Assert.True(registry.TryAcquire(key, Guid.NewGuid(), now.AddMinutes(5), new RunTerminationFence(), out _));
            Assert.True(registry.IsHeld(key));
        }

        [Fact]
        public void Release_IsIdempotent_AcrossEveryTerminalPath()
        {
            // 成功/失败/取消/超时/断管/关文档在宿主里共用同一个释放出口,故此处以「重复释放 + 错 runId 释放」建模。
            Gen.Int[1, 6].Array[1, 10].Sample(releaseBursts =>
            {
                var registry = new TargetLeaseRegistry();
                var key = new TargetKey(Guid.NewGuid(), Guid.NewGuid());
                Guid runId = Guid.NewGuid();
                DateTimeOffset deadline = DateTimeOffset.UtcNow.AddMinutes(5);
                var fence = new RunTerminationFence();

                Assert.True(registry.TryAcquire(key, runId, deadline, fence, out _));
                fence.CompleteProducer();

                int released = 0;
                foreach (int burst in releaseBursts)
                {
                    for (int i = 0; i < burst; i++)
                    {
                        if (registry.Release(key, runId)) released++;
                        // 异 runId 的迟到释放绝不能放掉别人的 lease。
                        Assert.False(registry.Release(key, Guid.NewGuid()));
                    }
                }

                // 幂等:无论调用多少次,恰好发生一次真实释放,且目标最终空闲无泄漏。
                Assert.Equal(1, released);
                Assert.False(registry.IsHeld(key));
                return registry.ActiveCount == 0;
            });
        }

        // ---- generation fence:取消后的迟到解算回调不得完成新 run ----

        [Fact]
        public async Task Completion_ResolvesOnceOnAcceptedTerminalReport()
        {
            Guid runId = Guid.NewGuid();
            var run = new GhRunContext(runId, 1);
            Assert.False(run.Completion.IsCompleted);

            Assert.True(run.TryComplete(runId, 1, ExecutionReport.Succeeded(runId)));
            Assert.True(run.Completion.IsCompleted);
            Assert.True((await run.Completion).Success);

            // 第二次终态被拒,已发布的结果不被改写。
            Assert.False(run.TryComplete(runId, 1, ExecutionReport.Fault(
                runId, ExecutionStatus.Failed, SkillErrorCodes.RuntimeFailed, "late")));
            Assert.True((await run.Completion).Success);
        }

        [Fact]
        public void Completion_StaysPendingAfterCancel_SoWaiterOwnsTerminalStatus()
        {
            Guid runId = Guid.NewGuid();
            var run = new GhRunContext(runId, 1);
            long staleGeneration = run.Generation;

            run.Cancel();

            // 取消后迟到的解算回调(持旧 generation)必须变 no-op,终态由等待方产出。
            Assert.False(run.TryComplete(runId, staleGeneration, ExecutionReport.Succeeded(runId)));
            Assert.False(run.Completion.IsCompleted);
            Assert.True(run.Token.IsCancellationRequested);
        }

        [Fact]
        public void LateCallbacksNeverContaminateANewerRun()
        {
            // 随机交错「旧 run 取消 → 旧回调迟到 → 新 run 完成」,新 run 的结果不得被旧回调改写。
            Gen.Int[1, 8].Array[1, 12].Sample(lateCallbackCounts =>
            {
                Guid oldRunId = Guid.NewGuid();
                var oldRun = new GhRunContext(oldRunId, 1);
                long capturedGeneration = oldRun.Generation;
                oldRun.Cancel();

                Guid newRunId = Guid.NewGuid();
                var newRun = new GhRunContext(newRunId, 2);
                Assert.True(newRun.TryComplete(newRunId, 2, ExecutionReport.Succeeded(newRunId)));

                foreach (int _ in lateCallbackCounts)
                {
                    // 旧 run 的迟到回调:既不能完成旧 run,也不能被误认作新 run 的回调。
                    Assert.False(oldRun.TryComplete(oldRunId, capturedGeneration, ExecutionReport.Succeeded(oldRunId)));
                    Assert.False(newRun.TryComplete(oldRunId, capturedGeneration, ExecutionReport.Fault(
                        oldRunId, ExecutionStatus.Failed, SkillErrorCodes.RuntimeFailed, "stale")));
                }

                Assert.False(oldRun.Completion.IsCompleted);
                Assert.Null(oldRun.Report);
                Assert.Equal(newRunId, newRun.Report.RunId);
                return newRun.Report.Success;
            });
        }
    }
}
