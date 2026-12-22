// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Router;

namespace AiMo.Router.Tests
{
    public class RouterInstanceLeaseTests
    {
        static string UniqueName() => "AiMo.Router.Tests." + Guid.NewGuid().ToString("N");

        [Fact]
        public async Task ReleaseFromAnotherThreadAllowsANewInstance()
        {
            string name = UniqueName();
            using var first = RouterInstanceLease.TryAcquire(name);
            Assert.NotNull(first);
            Assert.Null(await Task.Run(() => RouterInstanceLease.TryAcquire(name)));
            await Task.Run(() => first!.Dispose());
            using var second = RouterInstanceLease.TryAcquire(name);
            Assert.NotNull(second);
        }

        [Fact]
        public async Task ConcurrentCandidatesHaveExactlyOneOwner()
        {
            string name = UniqueName();
            RouterInstanceLease?[] leases = await Task.WhenAll(Enumerable.Range(0, 8)
                .Select(_ => Task.Run(() => RouterInstanceLease.TryAcquire(name))));
            try { Assert.Single(leases.Where(lease => lease != null)); }
            finally { foreach (var lease in leases) lease?.Dispose(); }
            using var next = RouterInstanceLease.TryAcquire(name);
            Assert.NotNull(next);
        }

        [Fact]
        public async Task RepeatedDisposeIsSafeAndDoesNotReleaseTheNextOwner()
        {
            string name = UniqueName();
            var first = RouterInstanceLease.TryAcquire(name)!;
            await Task.WhenAll(Enumerable.Range(0, 8).Select(_ => Task.Run(first.Dispose)));
            using var next = RouterInstanceLease.TryAcquire(name);
            Assert.NotNull(next);
            first.Dispose();
            Assert.Null(RouterInstanceLease.TryAcquire(name));
        }

        [Fact]
        public void AnAbandonedMutexCanBeAcquired()
        {
            string name = UniqueName();
            using var retained = new Mutex(false, name);
            var abandonedOwner = new Thread(() => retained.WaitOne());
            abandonedOwner.Start();
            Assert.True(abandonedOwner.Join(TimeSpan.FromSeconds(5)));
            using var lease = RouterInstanceLease.TryAcquire(name);
            Assert.NotNull(lease);
            Assert.Null(RouterInstanceLease.TryAcquire(name));
        }

        [Fact]
        public void ExceptionUnwindingReleasesTheLease()
        {
            string name = UniqueName();
            Assert.Throws<InvalidOperationException>((Action)(() =>
            {
                using var lease = RouterInstanceLease.TryAcquire(name);
                Assert.NotNull(lease);
                throw new InvalidOperationException("simulated host startup failure");
            }));
            using var next = RouterInstanceLease.TryAcquire(name);
            Assert.NotNull(next);
        }
    }
}
