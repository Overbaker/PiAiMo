// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using CsCheck;
using Xunit;

namespace AiMo.Common.Tests
{
    public class RunCancellationRegistryTests
    {
        [Fact]
        public void TombstonesExpireAtExactlySixtySeconds()
        {
            DateTimeOffset now = DateTimeOffset.UtcNow;
            var registry = new RunCancellationRegistry(() => now);
            Guid retained = Guid.NewGuid();
            Guid expired = Guid.NewGuid();
            Assert.False(registry.Cancel(retained));
            Assert.False(registry.Cancel(expired));
            now += TimeSpan.FromSeconds(60) - TimeSpan.FromTicks(1);
            using var first = new CancellationTokenSource();
            using var firstRegistration = registry.Register(retained, first);
            Assert.True(first.IsCancellationRequested);
            now += TimeSpan.FromTicks(1);
            using var second = new CancellationTokenSource();
            using var secondRegistration = registry.Register(expired, second);
            Assert.False(second.IsCancellationRequested);
            Assert.Equal(0, registry.TombstoneCount);
        }

        [Fact]
        public void CapacityEvictsOldestIntentAndRepeatedCancelDoesNotGrowMemory()
        {
            DateTimeOffset now = DateTimeOffset.UtcNow;
            var registry = new RunCancellationRegistry(() => now);
            Guid[] ids = Enumerable.Range(0, 4097).Select(_ => Guid.NewGuid()).ToArray();
            foreach (Guid runId in ids) Assert.False(registry.Cancel(runId));
            Assert.Equal(4096, registry.TombstoneCount);
            for (int i = 0; i < 10000; i++) Assert.False(registry.Cancel(ids[4096]));
            Assert.Equal(4096, registry.TombstoneCount);
            using var evicted = new CancellationTokenSource();
            using var oldest = registry.Register(ids[0], evicted);
            Assert.False(evicted.IsCancellationRequested);
            using var retained = new CancellationTokenSource();
            using var newest = registry.Register(ids[4096], retained);
            Assert.True(retained.IsCancellationRequested);
            Assert.Equal(4095, registry.TombstoneCount);
        }

        [Fact]
        public void RegisterAndCancelCallbacksRunOutsideTheRegistryLock()
        {
            var registry = new RunCancellationRegistry();
            Guid first = Guid.NewGuid();
            Assert.False(registry.Cancel(first));
            using var remembered = new CancellationTokenSource();
            using var live = new CancellationTokenSource();
            Action checkUnlocked = () =>
            {
                var observer = new Thread(() => { _ = registry.ActiveCount; }) { IsBackground = true };
                observer.Start();
                Assert.True(observer.Join(TimeSpan.FromSeconds(5)),
                    "The cancellation callback could not access the registry from another thread.");
            };
            using var rememberedCallback = remembered.Token.Register(checkUnlocked);
            using var liveCallback = live.Token.Register(checkUnlocked);
            using var rememberedRegistration = registry.Register(first, remembered);
            Guid second = Guid.NewGuid();
            using var liveRegistration = registry.Register(second, live);
            Assert.True(registry.Cancel(second));
        }

        [Fact]
        public void DuplicateActiveRunIsRejectedWithoutReplacingItsCancellation()
        {
            var registry = new RunCancellationRegistry();
            Guid runId = Guid.NewGuid();
            using var first = new CancellationTokenSource();
            using var second = new CancellationTokenSource();
            IDisposable original = registry.Register(runId, first);
            var duplicate = Assert.Throws<DuplicateRunRegistrationException>(() => registry.Register(runId, second));
            Assert.Equal(runId, duplicate.RunId);
            Assert.Equal(1, registry.ActiveCount);
            Assert.True(registry.Cancel(runId));
            Assert.True(first.IsCancellationRequested);
            Assert.False(second.IsCancellationRequested);

            original.Dispose();
            using var successor = registry.Register(runId, second);
            original.Dispose(); // A stale disposal cannot remove a subsequently admitted execution.
            Assert.True(registry.Cancel(runId));
            Assert.True(second.IsCancellationRequested);
        }

        [Fact]
        public async Task ConcurrentDuplicateRegistrationsAdmitExactlyOneCancellationOwner()
        {
            for (int round = 0; round < 50; round++)
            {
                var registry = new RunCancellationRegistry();
                Guid runId = Guid.NewGuid();
                CancellationTokenSource[] sources = Enumerable.Range(0, 16)
                    .Select(_ => new CancellationTokenSource()).ToArray();
                IDisposable?[] registrations = await Task.WhenAll(sources.Select(source => Task.Run(() =>
                {
                    try { return registry.Register(runId, source); }
                    catch (DuplicateRunRegistrationException) { return (IDisposable?)null; }
                })));
                try
                {
                    Assert.Single(registrations.Where(registration => registration != null));
                    Assert.True(registry.Cancel(runId));
                    Assert.Single(sources.Where(source => source.IsCancellationRequested));
                    Assert.Equal(1, registry.ActiveCount);
                }
                finally
                {
                    foreach (IDisposable? registration in registrations) registration?.Dispose();
                    foreach (CancellationTokenSource source in sources) source.Dispose();
                }
                Assert.Equal(0, registry.ActiveCount);
            }
        }

        [Fact]
        public async Task RejectedDuplicateBoundaryCannotUnregisterTheOriginalExecution()
        {
            var registry = new RunCancellationRegistry();
            Guid runId = Guid.NewGuid();
            var started = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            using var release = new ManualResetEventSlim();
            var request = new ExecutionRequest
            {
                RunId = runId,
                DeadlineUtc = DateTimeOffset.UtcNow.AddMinutes(1),
                Target = new SkillRunTargetSelector(),
            };
            Task<ExecutionReport> original = Task.Run(() => HostExecutionBoundary.Execute(request,
                registry.Register, (run, cancellation) =>
                {
                    started.SetResult(true);
                    Assert.True(release.Wait(TimeSpan.FromSeconds(10)), "The duplicate check did not release the original run.");
                    cancellation.Token.ThrowIfCancellationRequested();
                    return ExecutionReport.Succeeded(run.RunId);
                }));
            try
            {
                await started.Task.WaitAsync(TimeSpan.FromSeconds(5));
                bool duplicateExecuted = false;
                ExecutionReport rejected = HostExecutionBoundary.Execute(request, registry.Register, (run, _) =>
                {
                    duplicateExecuted = true;
                    return ExecutionReport.Fault(run.RunId, ExecutionStatus.Failed, SkillErrorCodes.TargetChanged);
                });
                Assert.Equal(SkillErrorCodes.InvalidRequest, rejected.ErrorCode);
                Assert.False(duplicateExecuted);
                Assert.Equal(1, registry.ActiveCount);
                Assert.True(registry.Cancel(runId));
            }
            finally
            {
                release.Set();
                await original.WaitAsync(TimeSpan.FromSeconds(5));
            }
            Assert.Equal(ExecutionStatus.Cancelled, (await original).Status);
            Assert.Equal(0, registry.ActiveCount);
        }

        [Fact]
        public void RandomCancellationLifetimeAndCapacityInterleavingsRemainBounded() =>
            Gen.Int[0, 47].Array[30, 100].Sample(operations =>
            {
                DateTimeOffset now = DateTimeOffset.UtcNow;
                var registry = new RunCancellationRegistry(() => now);
                Guid[] ids = Enumerable.Range(0, 8).Select(_ => Guid.NewGuid()).ToArray();
                var sources = new CancellationTokenSource?[8];
                var registrations = new IDisposable?[8];
                var pending = new Dictionary<Guid, DateTimeOffset>();
                var callbackCounts = new List<int[]>();
                bool pressured = false;
                try
                {
                    foreach (int operation in operations)
                    {
                        int index = operation / 6;
                        Guid runId = ids[index];
                        switch (operation % 6)
                        {
                            case 0:
                            case 1:
                                bool accepted = registry.Cancel(runId);
                                Assert.Equal(sources[index] != null, accepted);
                                if (!accepted) pending[runId] = now.AddSeconds(60);
                                break;
                            case 2:
                                if (sources[index] != null)
                                {
                                    using var duplicate = new CancellationTokenSource();
                                    Assert.Throws<DuplicateRunRegistrationException>(() => registry.Register(runId, duplicate));
                                    Assert.False(duplicate.IsCancellationRequested);
                                    break;
                                }
                                var source = new CancellationTokenSource();
                                var count = new int[1];
                                callbackCounts.Add(count);
                                source.Token.Register(() => Interlocked.Increment(ref count[0]));
                                sources[index] = source;
                                registrations[index] = registry.Register(runId, source);
                                Assert.Equal(pending.TryGetValue(runId, out DateTimeOffset expiry) && expiry > now,
                                    source.IsCancellationRequested);
                                pending.Remove(runId);
                                break;
                            case 3:
                                registrations[index]?.Dispose();
                                registrations[index]?.Dispose();
                                sources[index]?.Dispose();
                                registrations[index] = null;
                                sources[index] = null;
                                break;
                            case 4:
                                now += TimeSpan.FromSeconds(index * 10 + 1);
                                break;
                            default:
                                if (pressured) break;
                                for (int i = 0; i < 4097; i++)
                                    Assert.False(registry.Cancel(Guid.NewGuid()));
                                pressured = true;
                                pending.Clear(); // All older unknown-run intents were evicted.
                                break;
                        }
                        Assert.InRange(registry.TombstoneCount, 0, 4096);
                        Assert.Equal(sources.Count(source => source != null), registry.ActiveCount);
                        Assert.All(callbackCounts, count => Assert.InRange(count[0], 0, 1));
                    }
                }
                finally
                {
                    foreach (IDisposable? registration in registrations) registration?.Dispose();
                    foreach (CancellationTokenSource? source in sources) source?.Dispose();
                }
                Assert.Equal(0, registry.ActiveCount);
            }, iter: 80);
    }
}
