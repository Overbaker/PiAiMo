// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Router.Core.Runs;
using CsCheck;

namespace AiMo.Router.Tests;

/// <summary>
/// 生命周期状态机(task 4.10)。单向不是洁癖:能从 <c>ShuttingDown</c> 回到 <c>Listening</c>
/// 的状态机意味着关停期间新连接可以把 router 重新拉活,于是「排空后退出」永远等不到那一刻。
/// </summary>
public class RouterLifecycleTests
{
    [Fact]
    public void StartsUnlistening_AndOnlyListeningAcceptsRequests()
    {
        var lifecycle = new RouterLifecycle();
        Assert.Equal(RouterLifecycleState.Started, lifecycle.State);
        Assert.False(lifecycle.AcceptsRequests);

        Assert.True(lifecycle.TryBeginListening());
        Assert.True(lifecycle.AcceptsRequests);

        Assert.True(lifecycle.TryBeginShutdown());
        Assert.False(lifecycle.AcceptsRequests);
    }

    [Fact]
    public void ShutdownIsIrreversible()
    {
        var lifecycle = new RouterLifecycle();
        lifecycle.TryBeginListening();
        lifecycle.TryBeginShutdown();

        Assert.False(lifecycle.TryBeginListening());
        Assert.Equal(RouterLifecycleState.ShuttingDown, lifecycle.State);
    }

    /// <summary>
    /// PBT:把随机的转移请求(含大量回退)混着扔进去,状态序列必须**单调不减**,
    /// 且一旦进入关停就再也不接受请求。
    /// </summary>
    [Fact]
    public void StateOnlyEverMovesForward() =>
        Gen.Int[0, 3].Array[1, 40].Sample(moves =>
        {
            var lifecycle = new RouterLifecycle();
            var previous = RouterLifecycleState.Started;
            bool sawShutdown = false;

            foreach (int move in moves)
            {
                switch (move)
                {
                    case 0: lifecycle.TryBeginListening(); break;
                    case 1: lifecycle.TryBeginShutdown(); break;
                    case 2: lifecycle.TryTerminate(); break;
                    default: lifecycle.TryBeginListening(); break;
                }

                Assert.True((int)lifecycle.State >= (int)previous,
                    $"state went backwards: {previous} -> {lifecycle.State}");
                previous = lifecycle.State;

                sawShutdown |= previous >= RouterLifecycleState.ShuttingDown;
                if (sawShutdown) Assert.False(lifecycle.AcceptsRequests);
            }
        }, iter: 200);

    /// <summary>并发推进不会越级也不会重复成功 —— 每个目标状态恰好一个赢家。</summary>
    [Fact]
    public void ConcurrentAdvance_HasExactlyOneWinnerPerState()
    {
        var lifecycle = new RouterLifecycle();
        int listeners = 0;

        Task[] threads = Enumerable.Range(0, 16)
            .Select(_ => Task.Run(() => { if (lifecycle.TryBeginListening()) Interlocked.Increment(ref listeners); }))
            .ToArray();
        Task.WaitAll(threads);

        Assert.Equal(1, listeners);
    }
}
