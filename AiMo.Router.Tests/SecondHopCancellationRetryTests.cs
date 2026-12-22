// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Collections.Concurrent;
using System.Diagnostics;
using AiMo.Common.Execution;
using AiMo.Common.Transport;
using AiMo.Router.Core;
using AiMo.Router.Core.Abstractions;
using AiMo.Router.Tests.Support;

namespace AiMo.Router.Tests;

public class SecondHopCancellationRetryTests
{
    [Theory]
    [InlineData(1, CancelRunOutcome.Accepted)]
    [InlineData(3, CancelRunOutcome.Accepted)]
    [InlineData(1, CancelRunOutcome.AlreadyTerminal)]
    [InlineData(3, CancelRunOutcome.AlreadyTerminal)]
    public async Task NotFound_IsRetriedUntilAcknowledged(int misses, CancelRunOutcome acknowledgement)
    {
        var host = new RetryTransport();
        SkillRunRequest request = Requests.Operation("get_objects");
        ExecutionReport terminal = HostTerminal(request);
        host.Cancel = (attempt, token) =>
        {
            Assert.False(token.IsCancellationRequested);
            if (attempt <= misses) return Task.FromResult(CancelRunOutcome.NotFound);
            host.Completion.TrySetResult(terminal);
            return Task.FromResult(acknowledgement);
        };
        using RouterExecutionService router = Build(host, TimeSpan.FromSeconds(2));

        Task<ExecutionReport> run = router.ExecuteAsync(request, CancellationToken.None);
        await host.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Equal(CancelRunOutcome.Accepted, router.CancelRun(request.RunId));

        Assert.Same(terminal, await run.WaitAsync(TimeSpan.FromSeconds(5)));
        Assert.Equal(misses + 1, host.Attempts.Count);
        Assert.All(host.Attempts, attempt =>
        {
            Assert.Equal(host.OpenedEndpoint, attempt.Endpoint);
            Assert.Equal(request.RunId, attempt.RunId);
        });
        Assert.Same(terminal, router.GetRun(request.RunId)!.Report);
    }

    [Theory]
    [InlineData(CancelRunOutcome.Accepted)]
    [InlineData(CancelRunOutcome.AlreadyTerminal)]
    public async Task Acknowledgement_StopsRetriesButStillDrainsHost(CancelRunOutcome acknowledgement)
    {
        var host = new RetryTransport();
        var acknowledged = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        host.Cancel = (_, _) =>
        {
            acknowledged.TrySetResult();
            return Task.FromResult(acknowledgement);
        };
        using RouterExecutionService router = Build(host, TimeSpan.FromSeconds(2));
        SkillRunRequest request = Requests.Operation("get_objects");
        Task<ExecutionReport> run = router.ExecuteAsync(request, CancellationToken.None);
        await host.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        router.CancelRun(request.RunId);
        await acknowledged.Task.WaitAsync(TimeSpan.FromSeconds(5));

        await Task.Delay(150);
        Assert.False(run.IsCompleted);
        Assert.Single(host.Attempts);
        ExecutionReport terminal = HostTerminal(request);
        host.Completion.SetResult(terminal);
        Assert.Same(terminal, await run.WaitAsync(TimeSpan.FromSeconds(1)));
    }

    [Fact]
    public async Task AlwaysNotFound_RetriesWithBackoffOnlyWithinTheDrainBudget()
    {
        var host = new RetryTransport();
        host.Cancel = (_, _) => Task.FromResult(CancelRunOutcome.NotFound);
        using RouterExecutionService router = Build(host, TimeSpan.FromMilliseconds(350));
        SkillRunRequest request = Requests.Operation("get_objects");
        Task<ExecutionReport> run = router.ExecuteAsync(request, CancellationToken.None);
        await host.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        var elapsed = Stopwatch.StartNew();
        router.CancelRun(request.RunId);

        ExecutionReport terminal = await run.WaitAsync(TimeSpan.FromSeconds(1));

        Assert.InRange(elapsed.Elapsed.TotalMilliseconds, 250, 900);
        Assert.Equal(ExecutionStatus.Cancelled, terminal.Status);
        // Tight retry loops exceed this cap by orders of magnitude before the budget expires.
        Assert.InRange(host.Attempts.Count, 2, 12);
        int attemptsAtTerminal = host.Attempts.Count;
        await Task.Delay(150);
        Assert.Equal(attemptsAtTerminal, host.Attempts.Count);
        host.Completion.SetResult(ExecutionReport.Succeeded(request.RunId));
        Assert.Same(terminal, await router.ExecuteAsync(request, CancellationToken.None));
        Assert.Same(terminal, router.GetRun(request.RunId)!.Report);
    }

    [Fact]
    public async Task PendingCancel_CannotExtendTheSharedDrainBudget()
    {
        var host = new RetryTransport();
        var pendingCancel = new TaskCompletionSource<CancelRunOutcome>(
            TaskCreationOptions.RunContinuationsAsynchronously);
        host.Cancel = (_, _) => pendingCancel.Task; // Deliberately ignores its cancellation token.
        using RouterExecutionService router = Build(host, TimeSpan.FromMilliseconds(200));
        SkillRunRequest request = Requests.Operation("get_objects");
        Task<ExecutionReport> run = router.ExecuteAsync(request, CancellationToken.None);
        await host.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        router.CancelRun(request.RunId);

        ExecutionReport terminal;
        try
        {
            terminal = await run.WaitAsync(TimeSpan.FromMilliseconds(800));
            Assert.Equal(ExecutionStatus.Cancelled, terminal.Status);
            Assert.True(Assert.Single(host.Attempts).Token.IsCancellationRequested);
        }
        finally
        {
            pendingCancel.TrySetResult(CancelRunOutcome.NotFound);
            host.Completion.TrySetResult(ExecutionReport.Succeeded(request.RunId));
        }

        Assert.Same(terminal, await router.ExecuteAsync(request, CancellationToken.None));
        Assert.Single(host.Attempts);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(2)]
    public async Task HostCompletion_StopsPendingCancelAndPublishesOneTerminal(int misses)
    {
        var host = new RetryTransport();
        var cancelPending = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var pendingCancel = new TaskCompletionSource<CancelRunOutcome>(
            TaskCreationOptions.RunContinuationsAsynchronously);
        host.Cancel = (attempt, _) =>
        {
            if (attempt <= misses) return Task.FromResult(CancelRunOutcome.NotFound);
            cancelPending.TrySetResult();
            return pendingCancel.Task;
        };
        using RouterExecutionService router = Build(host, TimeSpan.FromSeconds(3));
        SkillRunRequest request = Requests.Operation("get_objects");
        ExecutionReport terminal = HostTerminal(request);
        Task<ExecutionReport> run = router.ExecuteAsync(request, CancellationToken.None);
        await host.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        Task<ExecutionReport> duplicate = router.ExecuteAsync(request, CancellationToken.None);
        router.CancelRun(request.RunId);

        try
        {
            await cancelPending.Task.WaitAsync(TimeSpan.FromSeconds(1));
            host.Completion.SetResult(terminal);

            Assert.Same(terminal, await run.WaitAsync(TimeSpan.FromMilliseconds(500)));
            Assert.Same(terminal, await duplicate.WaitAsync(TimeSpan.FromMilliseconds(500)));
            Assert.Equal(CancelRunOutcome.AlreadyTerminal, router.CancelRun(request.RunId));
            Assert.Same(terminal, router.GetRun(request.RunId)!.Report);
            Assert.True(host.Attempts.Last().Token.IsCancellationRequested);
        }
        finally
        {
            pendingCancel.TrySetResult(CancelRunOutcome.NotFound);
            host.Completion.TrySetResult(terminal);
        }

        await Task.Delay(150);
        Assert.Equal(misses + 1, host.Attempts.Count);
        Assert.Same(terminal, await router.ExecuteAsync(request, CancellationToken.None));
    }

    [Fact]
    public async Task HostCompletionWithNotFound_StopsBeforeAnotherAttempt()
    {
        var host = new RetryTransport();
        SkillRunRequest request = Requests.Operation("get_objects");
        ExecutionReport terminal = HostTerminal(request);
        host.Cancel = (_, _) =>
        {
            host.Completion.TrySetResult(terminal);
            return Task.FromResult(CancelRunOutcome.NotFound);
        };
        using RouterExecutionService router = Build(host, TimeSpan.FromSeconds(2));
        Task<ExecutionReport> run = router.ExecuteAsync(request, CancellationToken.None);
        await host.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
        router.CancelRun(request.RunId);

        Assert.Same(terminal, await run.WaitAsync(TimeSpan.FromMilliseconds(500)));
        await Task.Delay(150);
        Assert.Single(host.Attempts);
    }

    static RouterExecutionService Build(RetryTransport host, TimeSpan drainBudget)
    {
        var router = new RouterExecutionService(host, new FakeScriptCompiler(),
            timeouts: new RouterTimeouts(drainBudget, TimeSpan.FromSeconds(2)));
        router.Lifecycle.TryBeginListening();
        return router;
    }

    static ExecutionReport HostTerminal(SkillRunRequest request) =>
        ExecutionReport.Fault(request.RunId, ExecutionStatus.Cancelled,
            SkillErrorCodes.ExecutionCancelled, "host terminal preserved");

    sealed class RetryTransport : IHostTransport
    {
        readonly FakeHostTransport inner = new();
        int attemptCount;

        public RetryTransport()
        {
            inner.Execute = (request, _) =>
            {
                Started.TrySetResult(request);
                return Completion.Task;
            };
        }

        public TaskCompletionSource<ExecutionRequest> Started { get; } =
            new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource<ExecutionReport> Completion { get; } =
            new(TaskCreationOptions.RunContinuationsAsynchronously);
        public ConcurrentQueue<(HostEndpoint Endpoint, Guid RunId, CancellationToken Token)> Attempts { get; } = new();
        public Func<int, CancellationToken, Task<CancelRunOutcome>> Cancel { get; set; } =
            (_, _) => Task.FromResult(CancelRunOutcome.NotFound);
        public HostEndpoint OpenedEndpoint => inner.OpenedEndpoint;

        public Task<IHostControlSession> BeginSessionAsync(HostSessionRequest request, CancellationToken cancellationToken) =>
            inner.BeginSessionAsync(request, cancellationToken);

        public Task<CancelRunOutcome> CancelRunAsync(HostEndpoint endpoint, Guid runId, CancellationToken cancellationToken)
        {
            Attempts.Enqueue((endpoint, runId, cancellationToken));
            return Cancel(Interlocked.Increment(ref attemptCount), cancellationToken);
        }

        public Task<HostReachability> ProbeAsync(HostEndpoint endpoint, CancellationToken cancellationToken) =>
            inner.ProbeAsync(endpoint, cancellationToken);
    }
}
