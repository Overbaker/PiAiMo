// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using System.Threading.Tasks;
using AiMo.Common.Execution;
using AiMo.Common.Transport;
using CsCheck;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 控制管道监听池与取消登记(task 4.8)。
    ///
    /// 这里模拟整个池子的生命周期:N 个槽位、任意成功/失败交错,断言
    /// **在放弃之前池子始终是满的**。原缺陷正是「只在 accept 成功后补队」——
    /// 4 次 accept 前失败后池子归零、控制管道永久失聪,而且不报错。
    /// </summary>
    public class ControlListenerPoolTests
    {
        /// <summary>把池策略跑成一个真正的池:live 表示当前存活的监听槽位数。</summary>
        static (int MinLive, int FinalLive, bool GaveUp) Simulate(
            ControlListenerPool pool, bool[] slotSucceeds)
        {
            int live = pool.SlotCount;
            int minLive = live;
            bool gaveUp = false;
            int pending = live;

            foreach (bool succeeded in slotSucceeds)
            {
                if (pending == 0) break;

                bool replaced = false;
                if (succeeded && pool.OnAccepted() == ListenerReplacement.Immediate)
                {
                    replaced = true;
                    live++;      // 补的那个立刻上线
                    pending++;
                }

                // 该槽位收尾:自己下线
                live--;
                pending--;
                minLive = Math.Min(minLive, live);

                switch (pool.OnSlotFinished(replaced))
                {
                    case ListenerReplacement.AfterBackoff:
                        live++;
                        pending++;
                        break;
                    case ListenerReplacement.GiveUp:
                        gaveUp = true;
                        break;
                }
            }
            return (minLive, live, gaveUp);
        }

        [Fact]
        public void APoolThatKeepsAccepting_StaysFull() =>
            Gen.Bool.Array[1, 40].Sample(pattern =>
            {
                var pool = new ControlListenerPool(retryDelayMilliseconds: 0);
                bool[] allSucceed = pattern.Select(_ => true).ToArray();

                (int minLive, int finalLive, bool gaveUp) = Simulate(pool, allSucceed);

                return !gaveUp && minLive >= pool.SlotCount && finalLive == pool.SlotCount;
            }, iter: 200);

        /// <summary>
        /// **这条就是原缺陷的证伪**:accept 之前连续失败,只要还没到上限,池子就不能缩水。
        /// 旧实现在这里会一路掉到 0。
        /// </summary>
        [Fact]
        public void FailuresBeforeAccept_DoNotShrinkThePool()
        {
            var pool = new ControlListenerPool(slotCount: 4, maxConsecutiveStartupFailures: 8, retryDelayMilliseconds: 0);
            bool[] allFail = Enumerable.Repeat(false, 8).ToArray();

            (int minLive, int finalLive, bool gaveUp) = Simulate(pool, allFail);

            Assert.False(gaveUp);
            // 每个失败的槽位都补了一个替补,所以任意时刻至少 SlotCount-1 个存活(自己下线的那一瞬)。
            Assert.True(minLive >= pool.SlotCount - 1, $"pool shrank to {minLive}");
            Assert.Equal(pool.SlotCount, finalLive);
        }

        /// <summary>
        /// 环境性永久失败必须在上限处停手 —— 否则补队变成崩溃循环,那正是当初不补队的理由。
        /// 停手时要给出 <see cref="ListenerReplacement.GiveUp"/>,好让调用方**说出来**。
        /// </summary>
        [Fact]
        public void PermanentFailures_GiveUpAtTheCap_AndSaySo()
        {
            var pool = new ControlListenerPool(slotCount: 4, maxConsecutiveStartupFailures: 3, retryDelayMilliseconds: 0);

            for (int i = 0; i < 3; i++)
            {
                Assert.Equal(ListenerReplacement.AfterBackoff, pool.OnSlotFinished(alreadyReplaced: false));
            }
            Assert.Equal(ListenerReplacement.GiveUp, pool.OnSlotFinished(alreadyReplaced: false));
        }

        /// <summary>计的是**连续**失败:一次成功的 accept 就把计数清零,池子重新获得完整的重试预算。</summary>
        [Fact]
        public void OneSuccessfulAccept_ResetsTheFailureBudget()
        {
            var pool = new ControlListenerPool(slotCount: 4, maxConsecutiveStartupFailures: 3, retryDelayMilliseconds: 0);

            pool.OnSlotFinished(alreadyReplaced: false);
            pool.OnSlotFinished(alreadyReplaced: false);
            Assert.Equal(2, pool.ConsecutiveStartupFailures);

            pool.OnAccepted();
            Assert.Equal(0, pool.ConsecutiveStartupFailures);

            for (int i = 0; i < 3; i++)
            {
                Assert.Equal(ListenerReplacement.AfterBackoff, pool.OnSlotFinished(alreadyReplaced: false));
            }
        }

        /// <summary>每个槽位**恰好**补一个替补 —— accept 后已补过的,收尾时不能再补一次(池子会无限膨胀)。</summary>
        [Fact]
        public void ASlotThatAlreadyReplaced_DoesNotReplaceAgain()
        {
            var pool = new ControlListenerPool(retryDelayMilliseconds: 0);

            Assert.Equal(ListenerReplacement.Immediate, pool.OnAccepted());
            Assert.Equal(ListenerReplacement.None, pool.OnSlotFinished(alreadyReplaced: true));
        }

        [Fact]
        public void ADisposedPool_NeverReplaces()
        {
            var pool = new ControlListenerPool(retryDelayMilliseconds: 0);
            pool.MarkDisposed();

            Assert.Equal(ListenerReplacement.None, pool.OnAccepted());
            Assert.Equal(ListenerReplacement.None, pool.OnSlotFinished(alreadyReplaced: false));
        }

        /// <summary>N ≥ 4 个客户端同时连:池子的槽位数就是同时可受理数,少一个就有人连不上。</summary>
        [Fact]
        public void TheDefaultPool_AcceptsAtLeastFourSimultaneousClients()
        {
            var pool = new ControlListenerPool();

            Assert.True(pool.SlotCount >= 4, $"Only {pool.SlotCount} simultaneous control clients can be served.");
        }

        [Theory]
        [InlineData(0)]
        [InlineData(-1)]
        public void ADegeneratePool_IsRejectedAtConstruction(int slotCount)
        {
            // 0 槽位的池子不会报错,只会永远不受理 —— 那种失败极难从现象回溯到配置。
            Assert.Throws<ArgumentOutOfRangeException>(() => new ControlListenerPool(slotCount));
        }

        // ---- CancelRun 对已终态 run ----

        /// <summary>
        /// 已终态的 run 取消不了,而且**不得产生第二份报告**。
        /// 登记项在 run 结束时注销,于是取消只能返回 false —— 调用方据此回 <c>RunNotFound</c>。
        /// </summary>
        [Fact]
        public void CancellingATerminalRun_ReportsNotFound()
        {
            var registry = new RunCancellationRegistry();
            var runId = Guid.NewGuid();

            using (var cancellation = new System.Threading.CancellationTokenSource())
            using (registry.Register(runId, cancellation))
            {
                Assert.True(registry.Cancel(runId));
            }

            // run 已终态、登记已注销:再取消什么都不该发生。
            Assert.False(registry.Cancel(runId));
            Assert.False(registry.Cancel(runId));
        }

        [Fact]
        public void UnknownCancelReturnsFalseButIsRememberedWithinTheBound() =>
            Gen.Guid.Sample(runId =>
            {
                DateTimeOffset now = DateTimeOffset.UtcNow;
                var registry = new RunCancellationRegistry(() => now);
                Assert.False(registry.Cancel(runId));
                using var remembered = new System.Threading.CancellationTokenSource();
                using (registry.Register(runId, remembered))
                    Assert.True(remembered.IsCancellationRequested);
                Assert.False(registry.Cancel(runId));
                now += TimeSpan.FromSeconds(61);
                using var expired = new System.Threading.CancellationTokenSource();
                using (registry.Register(runId, expired))
                    Assert.False(expired.IsCancellationRequested);
            }, iter: 200);

        /// <summary>
        /// 并发取消是**幂等的受理**,不是抢锁:每个调用方都会得到 <c>CancelAccepted</c>。
        /// 这是对的 —— 取消本就协作式,「受理」表示「后续阶段边界会看到取消」,
        /// 而那对第八个调用方与对第一个同样成立。真正不能重复的是**终态报告**,
        /// 那由 run 自己的状态机保证(见 <c>RunStateTracker</c>),不是这里。
        /// </summary>
        [Fact]
        public async Task ConcurrentCancels_AreAllAccepted_AndCancelExactlyOnce()
        {
            var registry = new RunCancellationRegistry();
            var runId = Guid.NewGuid();

            using var cancellation = new System.Threading.CancellationTokenSource();
            int observedCancellations = 0;
            cancellation.Token.Register(() => System.Threading.Interlocked.Increment(ref observedCancellations));

            using (registry.Register(runId, cancellation))
            {
                bool[] results = await Task.WhenAll(
                    Enumerable.Range(0, 8).Select(_ => Task.Run(() => registry.Cancel(runId))));

                Assert.All(results, Assert.True);
            }

            // 令牌只翻一次:八次受理不会变成八次取消回调,下游也就不会被触发八遍。
            Assert.Equal(1, observedCancellations);
        }

        [Fact]
        public async Task CancelBeforeAndDuringRegistrationStillInvokesTheTokenExactlyOnce()
        {
            for (int round = 0; round < 100; round++)
            {
                var registry = new RunCancellationRegistry();
                Guid runId = Guid.NewGuid();
                using var cancellation = new System.Threading.CancellationTokenSource();
                int observed = 0;
                using var callback = cancellation.Token.Register(
                    () => System.Threading.Interlocked.Increment(ref observed));
                if (round % 2 == 0) Assert.False(registry.Cancel(runId));
                IDisposable? registration = null;
                await Task.WhenAll(
                    Task.Run(() => registration = registry.Register(runId, cancellation)),
                    Task.Run(() => registry.Cancel(runId)),
                    Task.Run(() => registry.Cancel(runId)));
                using (registration)
                {
                    Assert.True(cancellation.IsCancellationRequested);
                    Assert.True(registry.Cancel(runId));
                    Assert.Equal(1, observed);
                }
            }
        }
    }
}
