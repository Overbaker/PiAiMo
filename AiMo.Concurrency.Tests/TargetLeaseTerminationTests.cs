// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Threading;
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using CsCheck;
using Xunit;

namespace AiMo.Concurrency.Tests
{
    public class TargetLeaseTerminationTests
    {
        [Fact]
        public void EveryReleaseEntryPointPreservesRunningHostWork()
        {
            var registry = new TargetLeaseRegistry();
            var key = TargetKey.ForRun(TargetScope.GhDocument, Guid.NewGuid());
            var fence = new RunTerminationFence();
            var runId = Guid.NewGuid();
            IDisposable ticket = fence.AcquireWork();
            Assert.True(registry.TryAcquire(key, runId, DateTimeOffset.UtcNow.AddMinutes(1), fence, out _));
            fence.CompleteProducer();
            Assert.False(registry.Release(key, runId));
            Assert.False(registry.ReleaseKey(key));
            registry.ReleaseAll();
            Assert.True(registry.IsHeld(key));
            Assert.Equal(1, registry.ActiveCount);
            ticket.Dispose();
            Assert.True(registry.Release(key, runId));
            Assert.Equal(0, registry.ActiveCount);
        }

        [Fact]
        public void FinishedOwnerCanBeReclaimedEvenBeforeItsDeadline()
        {
            var registry = new TargetLeaseRegistry();
            var key = TargetKey.ForRun(TargetScope.GhDocument, Guid.NewGuid());
            var first = new RunTerminationFence();
            DateTimeOffset deadline = DateTimeOffset.UtcNow.AddMinutes(1);
            Guid firstRun = Guid.NewGuid();
            Assert.True(registry.TryAcquire(key, firstRun, deadline, first, out _));
            first.CompleteProducer();
            Assert.False(registry.IsHeld(key));
            Assert.True(registry.TryAcquire(key, Guid.NewGuid(), deadline, new RunTerminationFence(), out _));
            Assert.False(registry.Release(key, firstRun));
            Assert.True(registry.IsHeld(key));
        }

        [Fact]
        public void DeadlineScopeRequestsCancellationWithoutReleasingTheDocument()
        {
            DateTimeOffset now = DateTimeOffset.UtcNow;
            Action fireDeadline = null;
            using var cancellation = new ExecutionCancellationScope(now.AddSeconds(10),
                clock: () => now, schedule: (_, callback) =>
                {
                    fireDeadline = callback;
                    return new StubTimer();
                });
            var registry = new TargetLeaseRegistry(() => now);
            var key = TargetKey.ForRun(TargetScope.GhDocument, Guid.NewGuid());
            var fence = new RunTerminationFence();
            IDisposable work = fence.AcquireWork();
            Assert.True(registry.TryAcquire(key, Guid.NewGuid(), now.AddSeconds(10), fence, out _));
            now = now.AddSeconds(10);
            fireDeadline();
            Assert.True(cancellation.Token.IsCancellationRequested);
            Assert.Equal(ExecutionCancellationReason.Deadline, cancellation.Reason);
            fence.CompleteProducer();
            Assert.True(registry.IsHeld(key));
            Assert.False(registry.TryAcquire(key, Guid.NewGuid(), now.AddMinutes(1), new RunTerminationFence(), out _));
            work.Dispose();
            Assert.True(registry.TryAcquire(key, Guid.NewGuid(), now.AddMinutes(1), new RunTerminationFence(), out _));
        }

        [Fact]
        public void RandomLeaseClockCancellationAndWorkInterleavingsFollowAnOwnershipModel() =>
            Gen.Int[0, 71].Array[100, 350].Sample(operations =>
            {
                DateTimeOffset now = DateTimeOffset.UtcNow;
                var registry = new TargetLeaseRegistry(() => now);
                TargetKey[] keys = {
                    TargetKey.ForRun(TargetScope.GhDocument, Guid.NewGuid()),
                    TargetKey.ForRun(TargetScope.GhComponent, Guid.NewGuid())
                };
                var owners = new ModelOwner[2];
                var history = new List<ModelOwner>();
                int acquisitions = 0;
                foreach (int operation in operations)
                {
                    int index = (operation / 9) % 2;
                    ModelOwner owner = owners[index];
                    switch (operation % 9)
                    {
                        case 0:
                            DateTimeOffset deadline = now.AddSeconds(++acquisitions % 3 == 0 ? -1 : 10);
                            var candidate = new ModelOwner(index);
                            bool expected = deadline > now && (owner == null || owner.Terminated);
                            Assert.Equal(expected,
                                registry.TryAcquire(keys[index], candidate.RunId, deadline, candidate.Fence, out _));
                            if (expected)
                            {
                                // A newly granted owner must never overlap a modelled live predecessor.
                                Assert.True(owner == null || owner.Terminated);
                                owners[index] = candidate;
                                history.Add(candidate);
                            }
                            else candidate.Cancellation.Dispose();
                            break;
                        case 1:
                            now = now.AddSeconds(15);
                            break;
                        case 2:
                            owner?.Cancellation.Cancel();
                            break;
                        case 3:
                            if (owner == null) break;
                            if (owner.ProducerReturned)
                                Assert.Throws<InvalidOperationException>(() => owner.Fence.AcquireWork());
                            else
                                owner.Tickets.Add(owner.Fence.AcquireWork());
                            break;
                        case 4:
                            if (owner == null || owner.Tickets.Count == 0) break;
                            IDisposable ticket = owner.Tickets[owner.Tickets.Count - 1];
                            owner.Tickets.RemoveAt(owner.Tickets.Count - 1);
                            ticket.Dispose();
                            ticket.Dispose();
                            break;
                        case 5:
                            if (owner == null) break;
                            owner.ProducerReturned = true;
                            owner.Fence.CompleteProducer();
                            break;
                        case 6:
                            bool released = registry.Release(keys[index], owner?.RunId ?? Guid.NewGuid());
                            Assert.Equal(owner != null && owner.Terminated, released);
                            if (released) owners[index] = null;
                            break;
                        case 7:
                            if (history.Count == 0) break;
                            ModelOwner stale = history[operation % history.Count];
                            ModelOwner current = owners[stale.Index];
                            bool staleRelease = registry.Release(keys[stale.Index], stale.RunId);
                            Assert.Equal(current == stale && stale.Terminated, staleRelease);
                            if (staleRelease) owners[stale.Index] = null;
                            break;
                        default:
                            registry.ReleaseAll();
                            for (int i = 0; i < owners.Length; i++)
                                if (owners[i]?.Terminated == true) owners[i] = null;
                            break;
                    }
                    int retained = 0;
                    for (int i = 0; i < owners.Length; i++)
                    {
                        ModelOwner current = owners[i];
                        if (current != null)
                        {
                            retained++;
                            Assert.Equal(current.Terminated, current.Fence.IsCompleted);
                        }
                        Assert.Equal(current != null && !current.Terminated, registry.IsHeld(keys[i]));
                    }
                    Assert.Equal(retained, registry.ActiveCount);
                }
                foreach (ModelOwner owner in history)
                {
                    owner.Fence.CompleteProducer();
                    foreach (IDisposable ticket in owner.Tickets) ticket.Dispose();
                    owner.Cancellation.Dispose();
                }
                registry.ReleaseAll();
                Assert.Equal(0, registry.ActiveCount);
            }, iter: 400);

        sealed class ModelOwner
        {
            public ModelOwner(int index) => Index = index;
            public readonly int Index;
            public readonly Guid RunId = Guid.NewGuid();
            public readonly RunTerminationFence Fence = new RunTerminationFence();
            public readonly CancellationTokenSource Cancellation = new CancellationTokenSource();
            public readonly List<IDisposable> Tickets = new List<IDisposable>();
            public bool ProducerReturned;
            public bool Terminated => ProducerReturned && Tickets.Count == 0;
        }

        sealed class StubTimer : IDisposable
        {
            public void Dispose() { }
        }
    }
}
