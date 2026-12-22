// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Router.Core.Runs;
using CsCheck;

namespace AiMo.Router.Tests;

/// <summary>
/// 运行注册表(task 4.3–4.5)。三个上限与幂等都不是装饰:
/// 没有活跃上限,并发请求会把宿主与编译器一起压垮;没有终态容量与保留期,
/// 一个跑了一周的 router 会握着一周的报告;没有幂等,断线重连的重投会把同一件事做两遍。
/// </summary>
public class RouterRunRegistryTests
{
    static ExecutionReport Terminal(Guid runId) => ExecutionReport.Succeeded(runId);

    [Fact]
    public void ActiveLimit_RejectsWithoutQueueing()
    {
        var registry = new RouterRunRegistry(maxActiveRuns: 2);

        Assert.Equal(RouterAdmission.Admitted, registry.TryAdmit(Guid.NewGuid(), "a", default, out _));
        Assert.Equal(RouterAdmission.Admitted, registry.TryAdmit(Guid.NewGuid(), "b", default, out _));

        Assert.Equal(RouterAdmission.Busy, registry.TryAdmit(Guid.NewGuid(), "c", default, out RouterRunEntry? overflow));
        Assert.Null(overflow);
    }

    [Fact]
    public void SameRunIdSameDigest_IsARetry_NotASecondRun()
    {
        var registry = new RouterRunRegistry();
        Guid runId = Guid.NewGuid();

        Assert.Equal(RouterAdmission.Admitted, registry.TryAdmit(runId, "digest", default, out RouterRunEntry? first));
        Assert.Equal(RouterAdmission.Duplicate, registry.TryAdmit(runId, "digest", default, out RouterRunEntry? again));

        Assert.Same(first, again);
        Assert.Equal(1, registry.ActiveCount);
    }

    [Fact]
    public void SameRunIdDifferentDigest_IsRejected()
    {
        var registry = new RouterRunRegistry();
        Guid runId = Guid.NewGuid();

        registry.TryAdmit(runId, "one", default, out _);
        Assert.Equal(RouterAdmission.DigestMismatch, registry.TryAdmit(runId, "two", default, out _));
    }

    [Fact]
    public void TerminalRun_StaysRetrievable_ThenExpires()
    {
        DateTimeOffset now = new(2026, 7, 27, 12, 0, 0, TimeSpan.Zero);
        var registry = new RouterRunRegistry(terminalRetention: TimeSpan.FromMinutes(10), clock: () => now);
        Guid runId = Guid.NewGuid();

        registry.TryAdmit(runId, "d", default, out RouterRunEntry? entry);
        entry!.TryComplete(Terminal(runId), now);
        registry.Retire(entry);

        Assert.Equal(0, registry.ActiveCount);
        Assert.NotNull(registry.Find(runId));

        now = now.AddMinutes(11);
        Assert.Null(registry.Find(runId));
    }

    /// <summary>终态区被塞满时按先进先出裁剪,活跃区一条都不能少。</summary>
    [Fact]
    public void TerminalCapacity_IsEnforced()
    {
        DateTimeOffset now = new(2026, 7, 27, 12, 0, 0, TimeSpan.Zero);
        var registry = new RouterRunRegistry(terminalCapacity: 4, clock: () => now);

        for (int i = 0; i < 20; i++)
        {
            Guid runId = Guid.NewGuid();
            registry.TryAdmit(runId, "d" + i, default, out RouterRunEntry? entry);
            entry!.TryComplete(Terminal(runId), now);
            registry.Retire(entry);
        }

        Assert.True(registry.TerminalCount <= 4, $"terminal retention grew to {registry.TerminalCount}");
    }

    /// <summary>没有终态就 Retire 是编程错误 —— 静默接受会让注册表里躺着一条永远等不到结果的 run。</summary>
    [Fact]
    public void RetiringANonTerminalRun_Throws()
    {
        var registry = new RouterRunRegistry();
        registry.TryAdmit(Guid.NewGuid(), "d", default, out RouterRunEntry? entry);
        Assert.Throws<InvalidOperationException>(() => registry.Retire(entry!));
    }

    /// <summary>
    /// PBT(task 4.11):随机交错的取消/完成/超时/断管竞争同一个闸门,
    /// **恰好一个**能发布终态。出现第二份即证伪。
    /// </summary>
    [Fact]
    public void TerminalReportIsPublishedExactlyOnce() =>
        Gen.Int[2, 12].Sample(racers =>
        {
            Guid runId = Guid.NewGuid();
            using var entry = new RouterRunEntry(runId, "d", DateTimeOffset.UtcNow, default);
            var ready = new ManualResetEventSlim(false);
            int winners = 0;

            ExecutionStatus[] outcomes =
            {
                ExecutionStatus.Succeeded, ExecutionStatus.Cancelled,
                ExecutionStatus.TimedOut, ExecutionStatus.Failed,
            };

            Task[] threads = Enumerable.Range(0, racers).Select(index => Task.Run(() =>
            {
                ready.Wait();
                ExecutionStatus status = outcomes[index % outcomes.Length];
                ExecutionReport report = status == ExecutionStatus.Succeeded
                    ? ExecutionReport.Succeeded(runId)
                    : ExecutionReport.Fault(runId, status, "RuntimeFailed", index.ToString());
                if (entry.TryComplete(report, DateTimeOffset.UtcNow)) Interlocked.Increment(ref winners);
            })).ToArray();

            ready.Set();
            Task.WaitAll(threads);

            Assert.Equal(1, winners);
            Assert.True(entry.IsTerminal);
            Assert.NotNull(entry.Report);
            Assert.Same(entry.Report, entry.Completion.Result);
        }, iter: 60);
}
