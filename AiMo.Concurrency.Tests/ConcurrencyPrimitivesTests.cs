// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using CsCheck;
using Xunit;
using AiMo.Common.Execution;
using AiMo.Grasshopper.Connector;
using AiMo.Rhino.Pipeline;

namespace AiMo.Concurrency.Tests
{
    public class ConcurrencyPrimitivesTests
    {
        // ---- RhinoExecutionQueue:并行度恒 =1 ----
        [Fact]
        public async Task RhinoExecutionQueue_NeverRunsTwoWorksConcurrently()
        {
            var queue = new RhinoExecutionQueue();
            int concurrent = 0;
            int maxObserved = 0;
            object gate = new object();

            async Task<ExecutionReport> Work(CancellationToken ct)
            {
                int now = Interlocked.Increment(ref concurrent);
                lock (gate) { maxObserved = Math.Max(maxObserved, now); }
                await Task.Delay(2, ct);
                Interlocked.Decrement(ref concurrent);
                return ExecutionReport.Succeeded(Guid.NewGuid());
            }

            ExecutionReport[] results = await Task.WhenAll(
                Enumerable.Range(0, 40).Select(_ => queue.EnqueueAsync(Work, CancellationToken.None)));

            Assert.Equal(1, maxObserved);
            Assert.All(results, r => Assert.True(r.Success));
        }

        // ---- RhinoExecutionQueue:排队中被取消 -> 立即收敛,且不破坏单写 ----

        /// <summary>
        /// 前驱卡住时,被取消的排队项**立即**返回,不等前驱。
        ///
        /// 这条挡的是一次真实事故:等待前驱时不观察取消令牌,于是后面每个请求都吃满自己的截止时间,
        /// 再加 router 侧 30 秒 drain —— 2026-08-20 实测一个 120 秒的请求要 149.4 秒才拿到终态。
        /// 用「前驱永不结束」把那个条件放到极致:修好之前这条会挂到超时,修好之后毫秒级返回。
        /// </summary>
        [Fact]
        public async Task RhinoExecutionQueue_CancelledWhileQueued_ReturnsWithoutWaitingForThePredecessor()
        {
            var queue = new RhinoExecutionQueue();
            var blocked = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            using var cancellation = new CancellationTokenSource();

            Task<ExecutionReport> stuck = queue.EnqueueAsync(
                async _ => { await blocked.Task; return ExecutionReport.Succeeded(Guid.NewGuid()); },
                CancellationToken.None);

            bool secondStarted = false;
            Task<ExecutionReport> queued = queue.EnqueueAsync(
                _ => { secondStarted = true; return Task.FromResult(ExecutionReport.Succeeded(Guid.NewGuid())); },
                cancellation.Token);

            cancellation.Cancel();

            await Assert.ThrowsAnyAsync<OperationCanceledException>(
                () => queued.WaitAsync(TimeSpan.FromSeconds(5)));
            Assert.False(secondStarted, "a cancelled item must never reach its work delegate");
            Assert.False(stuck.IsCompleted, "the predecessor must still be running; nothing preempted it");

            blocked.SetResult(true);
            Assert.True((await stuck).Success);
        }

        /// <summary>
        /// 取消**不得**破坏并行度 1。
        ///
        /// 这条专门挡那个看起来更省事的修法:`previous.WaitAsync(token)`。
        /// 那样一来被取消的任务同时是 FIFO 尾,它一提前完成,下一项就会在前驱仍在运行时启动。
        /// </summary>
        [Fact]
        public async Task RhinoExecutionQueue_CancellingAQueuedItem_DoesNotLetTheNextOneOverlap()
        {
            var queue = new RhinoExecutionQueue();
            var release = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            using var cancellation = new CancellationTokenSource();

            int concurrent = 0;
            int maxObserved = 0;
            object gate = new object();

            async Task<ExecutionReport> Tracked(Func<Task> body)
            {
                int now = Interlocked.Increment(ref concurrent);
                lock (gate) { maxObserved = Math.Max(maxObserved, now); }
                await body();
                Interlocked.Decrement(ref concurrent);
                return ExecutionReport.Succeeded(Guid.NewGuid());
            }

            Task<ExecutionReport> first = queue.EnqueueAsync(
                _ => Tracked(() => release.Task), CancellationToken.None);
            Task<ExecutionReport> cancelled = queue.EnqueueAsync(
                _ => Tracked(() => Task.CompletedTask), cancellation.Token);
            Task<ExecutionReport> third = queue.EnqueueAsync(
                _ => Tracked(() => Task.CompletedTask), CancellationToken.None);

            cancellation.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(
                () => cancelled.WaitAsync(TimeSpan.FromSeconds(5)));

            // 第三项此刻**绝不能**已经跑起来:第一项还握着单写权。
            Assert.False(third.IsCompleted);

            release.SetResult(true);
            await first;
            await third;

            Assert.Equal(1, maxObserved);
        }

        /// <summary>取消一项不影响其余项:链条继续,顺序不变。</summary>
        [Fact]
        public async Task RhinoExecutionQueue_ACancelledItemDoesNotBreakFifoForTheRest()
        {
            var queue = new RhinoExecutionQueue();
            using var cancellation = new CancellationTokenSource();
            cancellation.Cancel();

            var order = new List<int>();
            object gate = new object();
            var tasks = new List<Task<ExecutionReport>>();

            for (int i = 0; i < 10; i++)
            {
                int index = i;
                CancellationToken token = index % 3 == 1 ? cancellation.Token : CancellationToken.None;
                tasks.Add(queue.EnqueueAsync(async _ =>
                {
                    await Task.Yield();
                    lock (gate) { order.Add(index); }
                    return ExecutionReport.Succeeded(Guid.NewGuid());
                }, token));
            }

            foreach (Task<ExecutionReport> task in tasks)
            {
                try { await task; } catch (OperationCanceledException) { }
            }

            Assert.Equal(
                Enumerable.Range(0, 10).Where(i => i % 3 != 1).ToList(),
                order);
        }

        /// <summary>
        /// **已经开跑的项,取消不得抢先给出答案。**
        ///
        /// Rhino 命令不可抢占。若取消在 work 运行中就把调用方的任务判成"已取消",
        /// 调用方会以为文档没被动过 —— 而命令仍在写,甚至会成功。那是一条谎报,
        /// 而调用方可能据此立刻再发一次,两次写并发打在同一个文档上。
        ///
        /// 这条是 codex 评审揪出来的:第一版实现的取消回调是无条件的。
        /// </summary>
        [Fact]
        public async Task RhinoExecutionQueue_CancellingARunningItem_DoesNotAnswerBeforeTheWorkFinishes()
        {
            var queue = new RhinoExecutionQueue();
            var started = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var finish = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            using var cancellation = new CancellationTokenSource();

            var report = ExecutionReport.Succeeded(Guid.NewGuid());
            Task<ExecutionReport> running = queue.EnqueueAsync(async _ =>
            {
                started.SetResult(true);
                await finish.Task;
                return report;
            }, cancellation.Token);

            await started.Task;
            cancellation.Cancel();

            // 命令还在跑:调用方**不能**已经拿到答案。
            await Task.Delay(50);
            Assert.False(running.IsCompleted, "a running Rhino command must not be reported as cancelled while it writes");

            finish.SetResult(true);
            Assert.Same(report, await running);
        }

        /// <summary>
        /// **同步跑完的 work 不得持锁执行。**
        ///
        /// 前驱已完成时,链条会一路同步跑进 work,而 Rhino 的执行正是同步的
        /// (`RhinoExecutor.ExecuteAsync` 先干活再 `Task.FromResult`)。若在锁里启动,
        /// 整条命令就持锁执行,其他入队者连自己的取消注册都排不上 ——
        /// 这条 lane 要解决的"排队中立即取消"于是当场失效。
        ///
        /// 判据:在 work 执行期间从另一个线程入队并取消,那一项必须立刻收敛。
        /// </summary>
        [Fact]
        public async Task RhinoExecutionQueue_ASynchronousWorkDoesNotBlockOtherCallersFromEnqueueing()
        {
            var queue = new RhinoExecutionQueue();
            var insideWork = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var releaseWork = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);

            // ⚠️ 队列空闲时 `EnqueueAsync` 会在**调用线程上就地**跑完同步 work
            // (`await previous` 立即完成,一路 inline)。这是本类一直以来的形状,不是本次引入的;
            // 但因此这第一次入队必须放到另一个线程上,否则测试线程会把自己堵死。
            Task<ExecutionReport>? first = null;
            var firstEnqueued = Task.Run(() =>
            {
                first = queue.EnqueueAsync(_ =>
                {
                // 完全同步:不 await,直接阻塞住这个线程 —— 与 Rhino 的执行形状一致。
                    insideWork.SetResult(true);
                    releaseWork.Task.GetAwaiter().GetResult();
                    return Task.FromResult(ExecutionReport.Succeeded(Guid.NewGuid()));
                }, CancellationToken.None);
            });

            await insideWork.Task;

            using var cancellation = new CancellationTokenSource();
            cancellation.Cancel();
            // 断言的正是**入队调用本身**能及时返回:它若卡在 _gate 上,这里就会超时。
            Task<ExecutionReport>? queued = null;
            // 语句体 lambda:表达式体会让 Task.Run 选到 Func<Task<T>> 重载并**解包**入队结果,
            // 于是这里 await 到的是那份已取消的调用方任务,而不是"入队完成"。
            await Task.Run(() =>
                {
                    queued = queue.EnqueueAsync(
                        _ => Task.FromResult(ExecutionReport.Succeeded(Guid.NewGuid())), cancellation.Token);
                })
                .WaitAsync(TimeSpan.FromSeconds(5));
            Assert.NotNull(queued);

            // 入队没有被锁挡住,取消也立刻生效 —— 全程第一项仍在同步执行中。
            await Assert.ThrowsAnyAsync<OperationCanceledException>(
                () => queued!.WaitAsync(TimeSpan.FromSeconds(5)));

            releaseWork.SetResult(true);
            await firstEnqueued.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.True((await first!).Success);
        }

        /// <summary>
        /// **P5**（change design 第四节）：随机交错的入队/取消序列下，并发度恒 1 且非取消项保持 FIFO。
        ///
        /// 举例测试只能覆盖我想得到的那几种交错；这条覆盖的是我想不到的。
        ///
        /// ⚠️ **写这条时我第一版断言写错了**，而它当场教了我一件真事：
        /// 取消发生在全部入队之后，而队列空闲时第一项**已经就地跑起来**（`EnqueueAsync` 在调用线程上
        /// 一路 inline 进 work），它已经赢了 `Queued → Running`。
        /// **已开跑的项不可被追溯取消** —— 那正是这次按评审修掉的那条设计：
        /// 报"已取消"而命令仍在写文档，是一条谎报。
        /// 所以不变量不是"被取消的一定没跑"，而是下面三条。
        /// </summary>
        [Fact]
        public void RhinoExecutionQueue_P5_ConcurrencyStaysOneAndSurvivorsKeepFifo()
        {
            Gen.Int[0, 3].Array[1, 14].Sample(plan =>
            {
                var queue = new RhinoExecutionQueue();
                using var cancellation = new CancellationTokenSource();

                int concurrent = 0;
                int maxObserved = 0;
                var order = new List<int>();
                object gate = new object();

                var tasks = new List<Task<ExecutionReport>>();
                var expected = new List<int>();

                for (int i = 0; i < plan.Length; i++)
                {
                    int index = i;
                    // plan[i] == 0 表示这一项用会被取消的令牌。
                    bool doomed = plan[i] == 0;
                    if (!doomed) expected.Add(index);

                    tasks.Add(queue.EnqueueAsync(async ct =>
                    {
                        int now = Interlocked.Increment(ref concurrent);
                        lock (gate)
                        {
                            maxObserved = Math.Max(maxObserved, now);
                            order.Add(index);
                        }
                        await Task.Yield();
                        Interlocked.Decrement(ref concurrent);
                        return ExecutionReport.Succeeded(Guid.NewGuid());
                    }, doomed ? cancellation.Token : CancellationToken.None));
                }

                cancellation.Cancel();

                foreach (Task<ExecutionReport> task in tasks)
                {
                    try { task.GetAwaiter().GetResult(); } catch (OperationCanceledException) { }
                }

                // ① 并发度恒 1。
                Assert.Equal(1, maxObserved);
                // ② 跑过的项严格保持提交顺序 —— 取消不得让后面的项插队。
                Assert.Equal(order.OrderBy(x => x).ToList(), order);
                // ③ 没被取消的项一个都不能丢。被取消的项**可能**跑过(只限已开跑的那一项)，
                //    所以这里是包含关系而不是相等 —— 写成相等就是断言一件不成立的事。
                Assert.All(expected, index => Assert.Contains(index, order));
            }, iter: 60);
        }

        // ---- TargetLeaseRegistry:同 key 单 lease 无重叠 + 无泄漏 ----
        [Fact]
        public async Task TargetLeaseRegistry_SameKey_AtMostOneHolder_AndNoLeak()
        {
            var registry = new TargetLeaseRegistry();
            var key = new TargetKey(Guid.NewGuid(), Guid.NewGuid());
            int concurrentHolders = 0;
            int maxHolders = 0;
            object gate = new object();

            async Task Contender()
            {
                Guid runId = Guid.NewGuid();
                for (int i = 0; i < 25; i++)
                {
                    var fence = new RunTerminationFence();
                    if (registry.TryAcquire(key, runId, DateTimeOffset.UtcNow.AddSeconds(30), fence, out _))
                    {
                        int now = Interlocked.Increment(ref concurrentHolders);
                        lock (gate) { maxHolders = Math.Max(maxHolders, now); }
                        await Task.Yield();
                        Interlocked.Decrement(ref concurrentHolders);
                        fence.CompleteProducer();
                        // Another contender may already have reclaimed the completed owner.
                        registry.Release(key, runId);
                    }
                    else
                    {
                        await Task.Yield();
                    }
                }
            }

            await Task.WhenAll(Enumerable.Range(0, 16).Select(_ => Contender()));

            Assert.Equal(1, maxHolders);
            Assert.Equal(0, registry.ActiveCount);
            Assert.False(registry.IsHeld(key));
        }

        // ---- TargetLeaseRegistry:释放需 key+runId 双匹配(防 ABA)----
        [Fact]
        public void TargetLeaseRegistry_ReleaseRequiresMatchingRunId()
        {
            var registry = new TargetLeaseRegistry();
            var key = new TargetKey(Guid.NewGuid(), Guid.NewGuid());
            Guid runA = Guid.NewGuid();
            Guid runB = Guid.NewGuid();
            DateTimeOffset deadline = DateTimeOffset.UtcNow.AddSeconds(30);
            var fenceA = new RunTerminationFence();
            var fenceB = new RunTerminationFence();

            Assert.True(registry.TryAcquire(key, runA, deadline, fenceA, out _));
            Assert.False(registry.TryAcquire(key, runB, deadline, fenceB, out _)); // 已被占用
            Assert.False(registry.Release(key, runB));                     // 错误 runId 不释放
            Assert.True(registry.IsHeld(key));
            Assert.False(registry.Release(key, runA));                     // 未终止也不释放
            fenceA.CompleteProducer();
            Assert.True(registry.Release(key, runA));                      // 正确 runId 释放
            Assert.False(registry.IsHeld(key));

            // A 释放后 B 获取;A 的迟到释放不能误放 B 的 lease
            Assert.True(registry.TryAcquire(key, runB, deadline, fenceB, out _));
            Assert.False(registry.Release(key, runA));
            Assert.True(registry.IsHeld(key));
        }

        // ---- GhRunContext:取消后迟到回调经 generation fence 变 no-op ----
        [Fact]
        public void GhRunContext_AcceptsExactlyOneTerminalCompletion_WhenNotCancelled()
        {
            Guid runId = Guid.NewGuid();
            var ctx = new GhRunContext(runId, generation: 0);
            long gen = ctx.Generation;

            // 非终态 → 拒绝
            Assert.False(ctx.TryComplete(runId, gen, new ExecutionReport { RunId = runId, Status = ExecutionStatus.Running }));
            Assert.Null(ctx.Report);
            // 终态 → 接受一次并原子保留
            Assert.True(ctx.TryComplete(runId, gen, ExecutionReport.Succeeded(runId)));
            Assert.NotNull(ctx.Report);
            Assert.Equal(runId, ctx.Report.RunId);
            // 二次完成 → 拒绝
            Assert.False(ctx.TryComplete(runId, gen, ExecutionReport.Succeeded(runId)));
        }

        [Fact]
        public void GhRunContext_AfterCancel_RejectsAllCompletions()
        {
            Guid runId = Guid.NewGuid();
            var ctx = new GhRunContext(runId, generation: 0);
            long gen0 = ctx.Generation;

            long gen1 = ctx.Cancel();
            Assert.NotEqual(gen0, gen1);
            Assert.True(ctx.IsCancellationRequested);
            Assert.True(ctx.Token.IsCancellationRequested);

            // 旧 generation 的迟到回调 → fence 拒绝
            Assert.False(ctx.TryComplete(runId, gen0, ExecutionReport.Succeeded(runId)));
            // 取消后即使 generation 匹配也拒绝(取消的 run 由管线单独产 Cancelled/TimedOut)
            Assert.False(ctx.TryComplete(runId, gen1, ExecutionReport.Succeeded(runId)));
            Assert.Null(ctx.Report);
        }

        [Fact]
        public void GhRunContext_WrongRunId_IsRejected()
        {
            var ctx = new GhRunContext(Guid.NewGuid(), 0);
            Assert.False(ctx.TryComplete(Guid.NewGuid(), 0, ExecutionReport.Succeeded(Guid.NewGuid())));
        }

        /// <summary>
        /// 缺陷回归(task 5.10b):TryComplete 原先无条件先把主序补到 Finalizing 再抢终态,而 InputRequired
        /// 只可由 Running 抵达 —— 于是这条终态在 GH 侧提交不了,run 停在 Finalizing 上永远等不到终态。
        /// </summary>
        [Fact]
        public void GhRunContext_AcceptsInputRequiredTerminal()
        {
            Guid runId = Guid.NewGuid();
            var ctx = new GhRunContext(runId, generation: 0);
            Assert.True(ctx.State.TryAdvanceThrough(ExecutionStatus.Running));

            Assert.True(ctx.TryComplete(runId, ctx.Generation,
                new ExecutionReport { RunId = runId, Status = ExecutionStatus.InputRequired }));

            Assert.Equal(ExecutionStatus.InputRequired, ctx.State.Status);
            Assert.Equal(ExecutionStatus.InputRequired, ctx.Report.Status);
        }

        // ---- TargetKey:按 (DocumentId, InstanceId) 相等/哈希/字典键 ----
        [Fact]
        public void TargetKey_EqualityByDocumentAndInstance()
        {
            Gen<(TargetKey a, TargetKey b)> pairs =
                from d in Gen.Guid
                from i in Gen.Guid
                from sameDoc in Gen.Bool
                from sameInst in Gen.Bool
                from d2 in Gen.Guid
                from i2 in Gen.Guid
                select (new TargetKey(d, i), new TargetKey(sameDoc ? d : d2, sameInst ? i : i2));

            pairs.Sample(p =>
            {
                bool expected = p.a.DocumentId == p.b.DocumentId && p.a.InstanceId == p.b.InstanceId;
                Assert.Equal(expected, p.a.Equals(p.b));
                if (expected)
                {
                    Assert.Equal(p.a.GetHashCode(), p.b.GetHashCode());
                }
            }, iter: 500);
        }

        [Fact]
        public void TargetKey_WorksAsDictionaryKey()
        {
            var key = new TargetKey(Guid.NewGuid(), Guid.NewGuid());
            var map = new Dictionary<TargetKey, int> { [key] = 7 };
            Assert.True(map.ContainsKey(new TargetKey(key.DocumentId, key.InstanceId)));
            Assert.Equal(7, map[new TargetKey(key.DocumentId, key.InstanceId)]);
        }

        // ---- RhinoExecutionQueue:严格 FIFO 顺序 ----
        [Fact]
        public async Task RhinoExecutionQueue_ExecutesInFifoSubmissionOrder()
        {
            var queue = new RhinoExecutionQueue();
            var order = new List<int>();
            object gate = new object();

            var tasks = new List<Task<ExecutionReport>>();
            for (int i = 0; i < 30; i++)
            {
                int index = i;
                tasks.Add(queue.EnqueueAsync(async ct =>
                {
                    await Task.Yield();
                    lock (gate) { order.Add(index); }
                    return ExecutionReport.Succeeded(Guid.NewGuid());
                }, CancellationToken.None));
            }

            await Task.WhenAll(tasks);
            Assert.Equal(Enumerable.Range(0, 30).ToList(), order);
        }

        // ---- RunStateTracker:主序单向前进 + 终态不可逆 + 终态恰一个赢家 ----
        [Fact]
        public void RunStateTracker_AdvancesOnlyForwardAlongMainSequence()
        {
            var state = new RunStateTracker(Guid.NewGuid());
            Assert.Equal(ExecutionStatus.Created, state.Status);

            Assert.False(state.TryAdvance(ExecutionStatus.Running));   // 跳级被拒
            Assert.Equal(ExecutionStatus.Created, state.Status);

            foreach (ExecutionStatus next in new[]
            {
                ExecutionStatus.Validating, ExecutionStatus.AcquiringTarget,
                ExecutionStatus.Queued, ExecutionStatus.Running, ExecutionStatus.Finalizing,
            })
            {
                Assert.True(state.TryAdvance(next));
            }

            Assert.False(state.TryAdvance(ExecutionStatus.Running));   // 倒退被拒
            Assert.Equal(ExecutionStatus.Finalizing, state.Status);
            Assert.False(state.IsTerminal);
        }

        [Fact]
        public void RunStateTracker_TerminalIsIrreversible()
        {
            var state = new RunStateTracker(Guid.NewGuid());
            Assert.True(state.TryAdvanceThrough(ExecutionStatus.Finalizing));
            Assert.True(state.TryAdvance(ExecutionStatus.Succeeded));
            Assert.True(state.IsTerminal);

            // 终态无出边:活动态与其它终态一律拒绝,状态不被改写。
            foreach (ExecutionStatus next in new[]
            {
                ExecutionStatus.Running, ExecutionStatus.Finalizing, ExecutionStatus.Succeeded,
                ExecutionStatus.Failed, ExecutionStatus.Cancelled, ExecutionStatus.TimedOut,
            })
            {
                Assert.False(state.TryAdvance(next));
            }
            Assert.Equal(ExecutionStatus.Succeeded, state.Status);
            Assert.Throws<ArgumentException>(() => state.TryAdvanceThrough(ExecutionStatus.Succeeded));
        }

        [Fact]
        public async Task RunStateTracker_ConcurrentTerminals_ExactlyOneWins()
        {
            for (int round = 0; round < 50; round++)
            {
                var state = new RunStateTracker(Guid.NewGuid());
                state.TryAdvanceThrough(ExecutionStatus.Finalizing);
                ExecutionStatus[] candidates =
                {
                    ExecutionStatus.Succeeded, ExecutionStatus.Failed,
                    ExecutionStatus.Cancelled, ExecutionStatus.TimedOut,
                };

                bool[] won = await Task.WhenAll(candidates.Select(s => Task.Run(() => state.TryAdvance(s))));

                Assert.Equal(1, won.Count(x => x));
                Assert.True(state.IsTerminal);
            }
        }

        // ---- TryCommitTerminal:终态提交的唯一入口(task 5.10b)----
        [Fact]
        public void RunStateTracker_CommitTerminal_RejectsNonTerminalAndLeavesStateUntouched()
        {
            var state = new RunStateTracker(Guid.NewGuid());
            Assert.Throws<ArgumentException>(() => state.TryCommitTerminal(ExecutionStatus.Running));
            Assert.Equal(ExecutionStatus.Created, state.Status);
        }

        /// <summary>Succeeded 只可由 Finalizing 抵达,因此提交它必须顺带把主序补齐 —— 宿主不必自己补。</summary>
        [Fact]
        public void RunStateTracker_CommitTerminal_FillsMainSequenceForOrdinaryTerminals()
        {
            var state = new RunStateTracker(Guid.NewGuid());
            Assert.True(state.TryCommitTerminal(ExecutionStatus.Succeeded));
            Assert.Equal(ExecutionStatus.Succeeded, state.Status);
        }

        /// <summary>
        /// 缺陷回归(task 5.10b):InputRequired 只能由 Running 直接抵达。宿主原先无条件先补到 Finalizing,
        /// 于是这条终态提交不了、run 停在 Finalizing 上再也等不到终态。
        /// </summary>
        [Fact]
        public void RunStateTracker_CommitTerminal_InputRequiredReachesRunningWithoutFinalizing()
        {
            var state = new RunStateTracker(Guid.NewGuid());
            Assert.True(state.TryAdvanceThrough(ExecutionStatus.Running));

            Assert.True(state.TryCommitTerminal(ExecutionStatus.InputRequired));
            Assert.Equal(ExecutionStatus.InputRequired, state.Status);
        }

        /// <summary>还没跑起来就没有 preflight 跑过、没人知道该问什么 —— 拒绝,且不得顺手把状态推走。</summary>
        [Theory]
        [InlineData(ExecutionStatus.Created)]
        [InlineData(ExecutionStatus.Validating)]
        [InlineData(ExecutionStatus.AcquiringTarget)]
        [InlineData(ExecutionStatus.Queued)]
        [InlineData(ExecutionStatus.Finalizing)]
        public void RunStateTracker_CommitTerminal_InputRequiredOutsideRunningLeavesStateUntouched(ExecutionStatus before)
        {
            var state = new RunStateTracker(Guid.NewGuid());
            if (before != ExecutionStatus.Created)
            {
                Assert.True(state.TryAdvanceThrough(before));
            }

            Assert.False(state.TryCommitTerminal(ExecutionStatus.InputRequired));
            Assert.Equal(before, state.Status);
        }

        [Fact]
        public async Task RunStateTracker_CommitTerminal_ConcurrentTerminalsExactlyOneWins()
        {
            for (int round = 0; round < 50; round++)
            {
                var state = new RunStateTracker(Guid.NewGuid());
                Assert.True(state.TryAdvanceThrough(ExecutionStatus.Running));
                ExecutionStatus[] candidates =
                {
                    ExecutionStatus.InputRequired, ExecutionStatus.Succeeded,
                    ExecutionStatus.Failed, ExecutionStatus.Cancelled, ExecutionStatus.TimedOut,
                };

                bool[] won = await Task.WhenAll(candidates.Select(s => Task.Run(() => state.TryCommitTerminal(s))));

                Assert.Equal(1, won.Count(x => x));
                Assert.Contains(state.Status, candidates);
            }
        }

        [Fact]
        public void RunStateTracker_AdvanceThrough_FillsMainSequenceButNeverGoesBack()
        {
            var state = new RunStateTracker(Guid.NewGuid());
            Assert.True(state.TryAdvanceThrough(ExecutionStatus.Queued));
            Assert.Equal(ExecutionStatus.Queued, state.Status);

            Assert.False(state.TryAdvanceThrough(ExecutionStatus.Validating)); // 已越过
            Assert.False(state.TryAdvanceThrough(ExecutionStatus.Queued));     // 原地
            Assert.Equal(ExecutionStatus.Queued, state.Status);

            Assert.True(state.TryAdvanceThrough(ExecutionStatus.Finalizing));
            Assert.True(state.TryAdvance(ExecutionStatus.Failed));             // 失败可从任意活动态抵达
        }

        // ---- Expiry or cancellation cannot substitute for observable host termination. ----
        [Fact]
        public void ExpiredLiveOwnerBlocksUntilObservableTermination()
        {
            DateTimeOffset now = DateTimeOffset.UtcNow;
            DateTimeOffset current = now;
            var registry = new TargetLeaseRegistry(() => current);
            var key = new TargetKey(Guid.NewGuid(), Guid.NewGuid());
            Guid runA = Guid.NewGuid();
            Guid runB = Guid.NewGuid();
            var fenceA = new RunTerminationFence();
            var fenceB = new RunTerminationFence();
            IDisposable hostWork = fenceA.AcquireWork();
            using var cancellation = new CancellationTokenSource();

            Assert.True(registry.TryAcquire(key, runA, now.AddSeconds(10), fenceA, out _));
            Assert.False(registry.TryAcquire(key, runB, now.AddSeconds(10), fenceB, out _));

            current = now.AddSeconds(11); // 越过 A 的 deadline
            Assert.True(registry.IsHeld(key));
            Assert.False(registry.TryAcquire(key, runB, current.AddSeconds(10), fenceB, out _));
            cancellation.Cancel();
            Assert.False(fenceA.IsCompleted);
            Assert.True(registry.IsHeld(key));
            Assert.False(registry.TryAcquire(key, runB, current.AddSeconds(10), fenceB, out _));
            fenceA.CompleteProducer();
            Assert.False(registry.Release(key, runA));
            Assert.False(registry.TryAcquire(key, runB, current.AddSeconds(10), fenceB, out _));
            hostWork.Dispose();
            Assert.True(registry.TryAcquire(key, runB, current.AddSeconds(10), fenceB, out _));
            Assert.False(registry.Release(key, runA)); // A 迟到释放对 B 无效
            Assert.True(registry.IsHeld(key));
        }

        // ---- TargetLeaseRegistry:拒绝已过期 deadline(RequestExpired 语义)----
        [Fact]
        public void TargetLeaseRegistry_RejectsAlreadyExpiredDeadline()
        {
            DateTimeOffset now = DateTimeOffset.UtcNow;
            var registry = new TargetLeaseRegistry(() => now);
            var key = new TargetKey(Guid.NewGuid(), Guid.NewGuid());

            Assert.False(registry.TryAcquire(key, Guid.NewGuid(), now.AddSeconds(-1), new RunTerminationFence(), out _));
            Assert.False(registry.TryAcquire(key, Guid.NewGuid(), now, new RunTerminationFence(), out _));
            Assert.False(registry.IsHeld(key));
            Assert.True(registry.TryAcquire(key, Guid.NewGuid(), now.AddSeconds(1), new RunTerminationFence(), out _));
        }
    }
}
