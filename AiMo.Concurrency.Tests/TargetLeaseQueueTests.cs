// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
#nullable enable
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using CsCheck;
using Xunit;

namespace AiMo.Concurrency.Tests
{
    /// <summary>
    /// host-integration 2.2 / design A6: for one document key at most one holder at any moment; waiters are
    /// granted in arrival order; a waiter that waits past the queue limit gets <c>TargetAiMoGHBusy</c>; a
    /// cancelled waiter leaves the queue without disturbing the others.
    /// </summary>
    public class TargetLeaseQueueTests
    {
        static readonly TimeSpan Generous = TimeSpan.FromSeconds(20);

        static TargetKey DocumentKey() => TargetKey.ForRun(TargetScope.GhDocument, Guid.NewGuid());

        static DateTimeOffset Deadline() => DateTimeOffset.UtcNow.AddMinutes(5);

        /// <summary>Starts a queued acquisition on its own thread and returns once it is visibly in the queue.</summary>
        static Task<(bool Acquired, TargetLease? Lease, string? Refusal)> Enqueue(
            TargetLeaseRegistry registry, TargetKey key, Guid runId, RunTerminationFence fence,
            CancellationToken cancellation, int expectedWaiting)
        {
            Task<(bool, TargetLease?, string?)> task = Task.Factory.StartNew(() =>
            {
                bool acquired = registry.TryAcquire(key, runId, Deadline(), fence, cancellation,
                    out TargetLease? lease, out string? refusal);
                return (acquired, lease, refusal);
            }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
            SpinWait.SpinUntil(() => registry.WaitingCount >= expectedWaiting || task.IsCompleted, Generous);
            Assert.True(registry.WaitingCount >= expectedWaiting, "waiter did not reach the queue");
            return task;
        }

        [Fact]
        public void FreeTargetIsGrantedImmediatelyWithoutQueueing()
        {
            var registry = new TargetLeaseRegistry(null, TimeSpan.FromSeconds(120));
            TargetKey key = DocumentKey();
            Assert.True(registry.TryAcquire(key, Guid.NewGuid(), Deadline(), new RunTerminationFence(),
                CancellationToken.None, out TargetLease? lease, out string? refusal));
            Assert.NotNull(lease);
            Assert.Null(refusal);
            Assert.Equal(0, registry.WaitingCount);
        }

        [Fact]
        public void WaitersAreGrantedInArrivalOrderAfterEachHolderTerminates()
        {
            var registry = new TargetLeaseRegistry(null, Generous);
            TargetKey key = DocumentKey();
            var holder = new RunTerminationFence();
            Assert.True(registry.TryAcquire(key, Guid.NewGuid(), Deadline(), holder, out _));

            var fences = Enumerable.Range(0, 4).Select(_ => new RunTerminationFence()).ToArray();
            var runs = fences.Select(_ => Guid.NewGuid()).ToArray();
            var tasks = new List<Task<(bool Acquired, TargetLease? Lease, string? Refusal)>>();
            for (int i = 0; i < fences.Length; i++)
                tasks.Add(Enqueue(registry, key, runs[i], fences[i], CancellationToken.None, i + 1));

            // A non-queueing acquire must not jump the queue while others wait.
            Assert.False(registry.TryAcquire(key, Guid.NewGuid(), Deadline(), new RunTerminationFence(), out _));

            holder.CompleteProducer();
            for (int i = 0; i < fences.Length; i++)
            {
                Assert.True(tasks[i].Wait(Generous));
                var (acquired, lease, refusal) = tasks[i].Result;
                Assert.True(acquired, refusal);
                Assert.Equal(runs[i], lease!.RunId);
                Assert.True(registry.IsHeld(key));
                for (int j = i + 1; j < tasks.Count; j++) Assert.False(tasks[j].IsCompleted);
                fences[i].CompleteProducer();
            }
            Assert.Equal(0, registry.WaitingCount);
        }

        [Fact]
        public void WaitingPastTheQueueLimitReturnsBusyAndLeavesTheHolderAlone()
        {
            TimeSpan limit = TimeSpan.FromMilliseconds(300);
            var registry = new TargetLeaseRegistry(null, limit);
            TargetKey key = DocumentKey();
            var holder = new RunTerminationFence();
            Guid holderRun = Guid.NewGuid();
            Assert.True(registry.TryAcquire(key, holderRun, Deadline(), holder, out _));

            var clock = Stopwatch.StartNew();
            bool acquired = registry.TryAcquire(key, Guid.NewGuid(), Deadline(), new RunTerminationFence(),
                CancellationToken.None, out TargetLease? lease, out string? refusal);
            clock.Stop();

            Assert.False(acquired);
            Assert.Null(lease);
            Assert.Equal(SkillErrorCodes.TargetAiMoGHBusy, refusal);
            Assert.True(clock.Elapsed >= limit - TimeSpan.FromMilliseconds(20), clock.Elapsed.ToString());
            Assert.True(registry.IsHeld(key));
            Assert.Equal(0, registry.WaitingCount);
            holder.CompleteProducer();
            Assert.True(registry.Release(key, holderRun));
        }

        [Fact]
        public void GhHostQueueLimitIsOneHundredTwentySeconds()
        {
            // The GH SessionHost constructs its registry with this limit (target-session delta); it is the value
            // the spec names, so pin the constant in the same place the queue semantics are tested.
            var registry = new TargetLeaseRegistry(null, TimeSpan.FromSeconds(120));
            Assert.Equal(TimeSpan.FromSeconds(120), registry.QueueWait);
            Assert.Throws<ArgumentOutOfRangeException>(() => new TargetLeaseRegistry(null, TimeSpan.FromSeconds(-1)));
        }

        [Fact]
        public void CancelledWaiterLeavesImmediatelyAndTheNextKeepsItsPlace()
        {
            var registry = new TargetLeaseRegistry(null, Generous);
            TargetKey key = DocumentKey();
            var holder = new RunTerminationFence();
            Assert.True(registry.TryAcquire(key, Guid.NewGuid(), Deadline(), holder, out _));

            using var cancelB = new CancellationTokenSource();
            Guid runB = Guid.NewGuid(), runC = Guid.NewGuid();
            var b = Enqueue(registry, key, runB, new RunTerminationFence(), cancelB.Token, 1);
            var c = Enqueue(registry, key, runC, new RunTerminationFence(), CancellationToken.None, 2);

            cancelB.Cancel();
            AggregateException error = Assert.Throws<AggregateException>(() => b.Wait(Generous));
            Assert.IsAssignableFrom<OperationCanceledException>(error.InnerException);
            Assert.Equal(1, registry.WaitingCount);
            Assert.False(c.IsCompleted);
            Assert.True(registry.IsHeld(key));

            holder.CompleteProducer();
            Assert.True(c.Wait(Generous));
            Assert.True(c.Result.Acquired);
            Assert.Equal(runC, c.Result.Lease!.RunId);
        }

        [Fact]
        public void ShutdownRejectsWaitersWithHostTerminatedAndGrantsNothing()
        {
            var registry = new TargetLeaseRegistry(null, Generous);
            TargetKey key = DocumentKey();
            var holder = new RunTerminationFence();
            Guid holderRun = Guid.NewGuid();
            Assert.True(registry.TryAcquire(key, holderRun, Deadline(), holder, out _));
            var waiter = Enqueue(registry, key, Guid.NewGuid(), new RunTerminationFence(), CancellationToken.None, 1);

            registry.RejectWaiters();
            Assert.True(waiter.Wait(Generous));
            Assert.False(waiter.Result.Acquired);
            Assert.Equal(SkillErrorCodes.HostTerminated, waiter.Result.Refusal);
            holder.CompleteProducer();
            Assert.True(registry.Release(key, holderRun));
            Assert.Equal(0, registry.ActiveCount);
        }

        [Fact]
        public void ExpiredDeadlineIsRefusedBeforeQueueing()
        {
            var registry = new TargetLeaseRegistry(null, Generous);
            Assert.False(registry.TryAcquire(DocumentKey(), Guid.NewGuid(), DateTimeOffset.UtcNow.AddSeconds(-1),
                new RunTerminationFence(), CancellationToken.None, out _, out string? refusal));
            Assert.Equal(SkillErrorCodes.RequestExpired, refusal);
            Assert.Equal(0, registry.WaitingCount);
        }

        [Fact]
        public void DifferentDocumentsDoNotQueueBehindEachOther()
        {
            var registry = new TargetLeaseRegistry(null, Generous);
            var holder = new RunTerminationFence();
            Assert.True(registry.TryAcquire(DocumentKey(), Guid.NewGuid(), Deadline(), holder, out _));
            Assert.True(registry.TryAcquire(DocumentKey(), Guid.NewGuid(), Deadline(), new RunTerminationFence(),
                CancellationToken.None, out _, out _));
            Assert.Equal(0, registry.WaitingCount);
        }

        /// <summary>
        /// A6 as a property: random numbers of competitors, random hold times and random cancellations on one key.
        /// Checked facts: no two holders overlap; grants follow arrival order among the waiters that were not
        /// cancelled; a cancelled waiter never ends up holding; the registry is empty afterwards.
        /// </summary>
        [Fact]
        public void RandomCompetitorsCancellationsAndHoldTimesKeepA6() =>
            Gen.Select(Gen.Int[2, 7], Gen.Int[0, 3].Array[7], Gen.Bool.Array[7]).Sample((count, holds, cancels) =>
            {
                var registry = new TargetLeaseRegistry(null, Generous);
                TargetKey key = DocumentKey();
                var initial = new RunTerminationFence();
                Assert.True(registry.TryAcquire(key, Guid.NewGuid(), Deadline(), initial, out _));

                int holders = 0, maxHolders = 0;
                var grants = new ConcurrentQueue<int>();
                var cancellations = Enumerable.Range(0, count).Select(_ => new CancellationTokenSource()).ToArray();
                var tasks = new List<Task<bool>>();
                for (int i = 0; i < count; i++)
                {
                    int index = i;
                    var fence = new RunTerminationFence();
                    Task<bool> task = Task.Factory.StartNew(() =>
                    {
                        bool acquired;
                        try
                        {
                            acquired = registry.TryAcquire(key, Guid.NewGuid(), Deadline(), fence,
                                cancellations[index].Token, out _, out _);
                        }
                        catch (OperationCanceledException)
                        {
                            fence.CompleteProducer();
                            return false;
                        }
                        if (acquired)
                        {
                            int now = Interlocked.Increment(ref holders);
                            InterlockedMax(ref maxHolders, now);
                            grants.Enqueue(index);
                            if (holds[index] > 0) Thread.Sleep(holds[index]);
                            Interlocked.Decrement(ref holders);
                        }
                        fence.CompleteProducer();
                        return acquired;
                    }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);
                    SpinWait.SpinUntil(() => registry.WaitingCount >= index + 1 || task.IsCompleted, Generous);
                    tasks.Add(task);
                }

                for (int i = 0; i < count; i++)
                    if (cancels[i]) cancellations[i].Cancel();
                initial.CompleteProducer();
                Assert.True(Task.WaitAll(tasks.ToArray(), Generous));

                int[] granted = grants.ToArray();
                Assert.True(maxHolders <= 1, $"overlap: {maxHolders} holders");
                // Arrival order among grants.
                for (int i = 1; i < granted.Length; i++) Assert.True(granted[i - 1] < granted[i], string.Join(",", granted));
                // Every waiter that was never cancelled was granted.
                for (int i = 0; i < count; i++)
                    if (!cancels[i]) Assert.Contains(i, granted);
                Assert.Equal(granted.Length, tasks.Count(task => task.Result));
                Assert.Equal(0, registry.WaitingCount);
                Assert.False(registry.IsHeld(key));
                registry.ReleaseAll();
                Assert.Equal(0, registry.ActiveCount);
                foreach (var source in cancellations) source.Dispose();
            }, iter: 60, threads: 1);

        static void InterlockedMax(ref int target, int value)
        {
            int current;
            while ((current = Volatile.Read(ref target)) < value
                && Interlocked.CompareExchange(ref target, value, current) != current)
            {
            }
        }
    }
}
