// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Targeting;

namespace AiMo.Concurrency.Tests;

public class HostExecutionBoundaryTests
{
    [Theory]
    [InlineData("RunId")]
    [InlineData("Target")]
    [InlineData("DeadlineUtc")]
    [InlineData("SchemaVersion")]
    public void MalformedFramesNeverRegisterOrRun(string missing)
    {
        var request = Request();
        if (missing == "RunId") request.RunId = Guid.Empty;
        if (missing == "Target") request.Target = null;
        if (missing == "DeadlineUtc") request.DeadlineUtc = default;
        if (missing == "SchemaVersion") request.SchemaVersion = "old";
        var report = HostExecutionBoundary.Execute(request,
            (_, _) => throw new InvalidOperationException("Must not register"),
            (_, _) => throw new InvalidOperationException("Must not execute"));
        Assert.Equal(SkillErrorCodes.InvalidRequest, report.ErrorCode);
    }

    [Fact]
    public void CancellationAtRegistrationPrecedesTargetAndLeaseWork()
    {
        bool executed = false;
        bool disposed = false;
        var report = HostExecutionBoundary.Execute(Request(),
            (_, source) => { source.Cancel(); return new Cleanup(() => disposed = true); },
            (request, _) => { executed = true; return ExecutionReport.Succeeded(request.RunId); });
        Assert.False(executed);
        Assert.True(disposed);
        Assert.Equal(SkillErrorCodes.ExecutionCancelled, report.ErrorCode);
    }

    [Fact]
    public void AlreadyExpiredRequestNeverRunsAndReportsDeadlineCause()
    {
        var request = Request();
        request.DeadlineUtc = DateTimeOffset.UtcNow.AddSeconds(-1);
        bool registered = false;
        var report = HostExecutionBoundary.Execute(request,
            (_, _) => { registered = true; return new Cleanup(() => { }); },
            (_, _) => throw new InvalidOperationException("Must not execute"));
        Assert.True(registered);
        Assert.Equal(ExecutionStatus.TimedOut, report.Status);
    }

    [Fact]
    public void CancellationDuringWorkKeepsObservedEffects()
    {
        var request = Request();
        var effects = new EffectSet();
        var report = HostExecutionBoundary.Execute(request, (_, _) => new Cleanup(() => { }),
            (run, cancellation) =>
            {
                cancellation.ExternalSource.Cancel();
                var result = ExecutionReport.Succeeded(run.RunId);
                result.Effects = effects;
                return result;
            });
        Assert.Equal(ExecutionStatus.Cancelled, report.Status);
        Assert.Same(effects, report.Effects);
    }

    static ExecutionRequest Request() => new()
    {
        RunId = Guid.NewGuid(), DeadlineUtc = DateTimeOffset.UtcNow.AddMinutes(1),
        Target = new SkillRunTargetSelector(),
    };

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void CancellationAlsoWinsOverAFollowingFailureOrException(bool throws)
    {
        var report = HostExecutionBoundary.Execute(Request(), (_, _) => new Cleanup(() => { }),
            (run, cancellation) =>
            {
                cancellation.ExternalSource.Cancel();
                if (throws) throw new InvalidOperationException("late failure");
                return ExecutionReport.Fault(run.RunId, ExecutionStatus.Failed,
                    SkillErrorCodes.RuntimeFailed, "late failure");
            });
        Assert.Equal(ExecutionStatus.Cancelled, report.Status);
        Assert.Equal(SkillErrorCodes.ExecutionCancelled, report.ErrorCode);
        Assert.Contains("late failure", report.ErrorDetail);
    }
    sealed class Cleanup(Action action) : IDisposable { public void Dispose() => action(); }
}
