// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;

namespace AiMo.Concurrency.Tests;

public class ExecutionCancellationScopeTests
{
    sealed class ManualTimer : IDisposable
    {
        public Action Fire = () => { };
        public TimeSpan Due;
        public bool Disposed;
        public IDisposable Schedule(TimeSpan due, Action fire) { Due = due; Fire = fire; return this; }
        public void Dispose() => Disposed = true;
    }

    [Fact]
    public void AllFiniteDeadlinesArmAndExpiredDeadlinesCancelImmediately()
    {
        var random = new Random(2409);
        DateTimeOffset now = new DateTimeOffset(2026, 9, 4, 0, 0, 0, TimeSpan.Zero);
        for (int i = 0; i < 400; i++)
        {
            int seconds = random.Next(-600, 601);
            var timer = new ManualTimer();
            using var scope = new ExecutionCancellationScope(now.AddSeconds(seconds), clock: () => now,
                schedule: timer.Schedule);
            if (seconds > 0)
            {
                Assert.False(scope.Token.IsCancellationRequested);
                Assert.Equal(TimeSpan.FromSeconds(seconds), timer.Due);
                timer.Fire();
            }
            Assert.True(scope.Token.IsCancellationRequested);
            Assert.Equal(ExecutionCancellationReason.Deadline, scope.Reason);
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void FirstCauseWinsEvenWhenSecondSourceFiresAndEffectsAreRetained(bool deadlineFirst)
    {
        var timer = new ManualTimer();
        using var scope = new ExecutionCancellationScope(DateTimeOffset.UtcNow.AddMinutes(1), schedule: timer.Schedule);
        int observed = 0;
        using var registration = scope.Token.Register(() => observed++);
        if (deadlineFirst) { timer.Fire(); scope.ExternalSource.Cancel(); }
        else { scope.ExternalSource.Cancel(); timer.Fire(); }
        var report = ExecutionReport.Succeeded(Guid.NewGuid());
        report.Effects = new EffectSet();
        var effects = report.Effects;
        Assert.Same(report, scope.Normalize(report));
        Assert.Same(effects, report.Effects);
        Assert.Equal(1, observed);
        Assert.Equal(deadlineFirst ? ExecutionStatus.TimedOut : ExecutionStatus.Cancelled, report.Status);
        Assert.Equal(deadlineFirst ? SkillErrorCodes.ExecutionTimedOut : SkillErrorCodes.ExecutionCancelled, report.ErrorCode);
    }

    [Fact]
    public async Task ConcurrentCancelAndDeadlineHaveOneStableCause()
    {
        for (int i = 0; i < 200; i++)
        {
            var timer = new ManualTimer();
            using var scope = new ExecutionCancellationScope(DateTimeOffset.UtcNow.AddMinutes(1), schedule: timer.Schedule);
            int callbacks = 0;
            using var registration = scope.Token.Register(() => Interlocked.Increment(ref callbacks));
            await Task.WhenAll(Task.Run(timer.Fire), Task.Run(() => scope.ExternalSource.Cancel()));
            var reason = scope.Reason;
            Assert.NotEqual(ExecutionCancellationReason.None, reason);
            Assert.Equal(1, callbacks);
            scope.Dispose();
            timer.Fire(); // A callback already queued at Dispose must be harmless.
            Assert.Equal(reason, scope.Reason);
        }
    }

    [Fact]
    public void DisposeWithoutCancellationDoesNotInventACause()
    {
        var timer = new ManualTimer();
        var scope = new ExecutionCancellationScope(DateTimeOffset.UtcNow.AddMinutes(1), schedule: timer.Schedule);
        scope.Dispose();
        timer.Fire();
        Assert.True(timer.Disposed);
        Assert.Equal(ExecutionCancellationReason.None, scope.Reason);
    }

    [Fact]
    public async Task ConcurrentDisposeAndSignalsKeepTheWinningCauseAndTokenConsistent()
    {
        for (int i = 0; i < 200; i++)
        {
            var timer = new ManualTimer();
            using var parent = new CancellationTokenSource();
            var scope = new ExecutionCancellationScope(DateTimeOffset.UtcNow.AddMinutes(1),
                parent.Token, schedule: timer.Schedule);
            CancellationToken observed = scope.Token;
            await Task.WhenAll(Task.Run(timer.Fire), Task.Run(parent.Cancel), Task.Run(scope.Dispose));
            var winner = scope.Reason;
            Assert.Equal(winner != ExecutionCancellationReason.None, observed.IsCancellationRequested);
            timer.Fire();
            Assert.Equal(winner, scope.Reason);
            scope.Dispose();
        }
    }

    [Fact]
    public void MissingDeadlineIsRefused() =>
        Assert.Throws<ArgumentException>(() => new ExecutionCancellationScope(default));

    [Fact]
    public async Task ProductionTimerReallyCancelsTheToken()
    {
        using var scope = new ExecutionCancellationScope(DateTimeOffset.UtcNow.AddMilliseconds(30));
        var completion = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        using var registration = scope.Token.Register(() => completion.TrySetResult(true));
        Assert.True(await completion.Task.WaitAsync(TimeSpan.FromSeconds(5)));
        Assert.Equal(ExecutionCancellationReason.Deadline, scope.Reason);
    }
}
