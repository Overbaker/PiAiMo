// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Reflection;
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using AiMo.Common.Threading;
using AiMo.Compile.Compilation;
using AiMo.TestSupport;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace AiMo.Router.Tests;

/// <summary>
/// Executes the actual SessionHost admission methods without loading Rhino/GH. Only the UI,
/// runner and operation endpoints are substitutes; target policy, leases and fences are real.
/// Runtime host acceptance still has to establish the behavior of those three endpoints.
/// </summary>
public class GhAdmissionExecutionTests
{
    static readonly TimeSpan Budget = TimeSpan.FromSeconds(5);
    static readonly Lazy<Type> Production = new(() => CompileHost(moveLiveValidationBeforeAdmission: false));

    [Fact]
    public async Task ContenderReturnsBusyWhileOwnerWaitsForUiWithoutDispatchingAnotherCallback()
    {
        var observed = await ObserveContender(Production.Value);
        Assert.True(observed.OwnerHeldLease);
        Assert.True(observed.BusyBeforeUi);
        Assert.Equal(1, observed.UiPosts);
    }

    [Fact]
    public async Task MovingProductionLiveValidationBeforeAdmissionReproducesTheUiQueueRegression()
    {
        // This mutation moves the production syntax node. It does not recreate an admission algorithm.
        var observed = await ObserveContender(CompileHost(moveLiveValidationBeforeAdmission: true));
        Assert.False(observed.OwnerHeldLease);
        Assert.False(observed.BusyBeforeUi);
        Assert.Equal(2, observed.UiPosts);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void FrozenFrameMismatchNeverReachesUiOrHostWork(bool codeLane)
    {
        var host = new Host(Production.Value, DispatchThatThrows());
        var frozen = Target();
        var request = Request(frozen, codeLane);
        request.Target.DocumentId = Guid.NewGuid();
        int writes = 0;
        var report = host.Run(frozen, request, hasRunner: codeLane,
            work: (run, _, _) => { writes++; return ExecutionReport.Succeeded(run.RunId); });
        Assert.Equal(SkillErrorCodes.TargetChanged, report.ErrorCode);
        Assert.Equal(0, writes);
        Assert.Equal(0, host.Leases.ActiveCount);
    }

    [Fact]
    public void LiveTargetDriftReturnsTargetChangedAndReleasesTheFrozenDocument()
    {
        var host = new Host(Production.Value, InlineUi());
        var frozen = Target();
        var moved = frozen.WithGeneration(0);
        moved.DocumentId = Guid.NewGuid();
        int writes = 0;
        var report = host.Run(frozen, Request(frozen), read: () => moved,
            work: (run, _, _) => { writes++; return ExecutionReport.Succeeded(run.RunId); });
        Assert.Equal(SkillErrorCodes.TargetChanged, report.ErrorCode);
        Assert.Equal(0, writes);
        AssertReleasedAndReusable(host, frozen);
    }

    [Fact]
    public async Task CancellationBeforeQueuedUiCallbackSkipsTheLiveReadAndReleasesAdmission()
    {
        var ui = new QueuedUi();
        var host = new Host(Production.Value, ui.Dispatcher);
        var frozen = Target();
        using var cancellation = new CancellationTokenSource();
        int reads = 0, writes = 0;
        var running = Task.Run(() => host.Run(frozen, Request(frozen), cancellation.Token,
            read: () => { reads++; return frozen; },
            work: (run, _, _) => { writes++; return ExecutionReport.Succeeded(run.RunId); }));
        try
        {
            await ui.FirstPost.Task.WaitAsync(Budget);
            Assert.True(host.Leases.IsHeld(Key(frozen)));
            cancellation.Cancel();
            ui.Release();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => running.WaitAsync(Budget));
            Assert.Equal(0, reads);
            Assert.Equal(0, writes);
            AssertReleasedAndReusable(host, frozen);
        }
        finally
        {
            ui.Release();
            await Settle(running);
        }
    }

    [Fact]
    public void CancellationAfterLiveReadStillPreventsHostWorkAndReleasesAdmission()
    {
        var host = new Host(Production.Value, InlineUi());
        var frozen = Target();
        using var cancellation = new CancellationTokenSource();
        int writes = 0;
        Assert.ThrowsAny<OperationCanceledException>(() => host.Run(frozen, Request(frozen), cancellation.Token,
            read: () => { cancellation.Cancel(); return frozen; },
            work: (run, _, _) => { writes++; return ExecutionReport.Succeeded(run.RunId); }));
        Assert.Equal(0, writes);
        AssertReleasedAndReusable(host, frozen);
    }

    [Theory]
    [InlineData("dispatch")]
    [InlineData("live-read")]
    [InlineData("runner")]
    [InlineData("operation")]
    public void EveryAdmittedExceptionPathReleasesTheDocument(string location)
    {
        var ui = new SwitchableUi();
        bool failOperation = location == "operation";
        var host = new Host(Production.Value, ui.Dispatcher, (run, _) =>
        {
            if (failOperation) throw new InvalidOperationException("operation failure");
            return ExecutionReport.Succeeded(run.RunId);
        });
        var frozen = Target();
        ui.Fail = location == "dispatch";
        Assert.Throws<InvalidOperationException>(() => host.Run(frozen, Request(frozen, location != "operation"),
            hasRunner: location != "operation",
            read: () => location == "live-read" ? throw new InvalidOperationException("live read failure") : frozen,
            work: (run, _, _) => location == "runner"
                ? throw new InvalidOperationException("runner failure") : ExecutionReport.Succeeded(run.RunId)));
        ui.Fail = false;
        failOperation = false;
        AssertReleasedAndReusable(host, frozen);
    }

    [Fact]
    public async Task AnEarlyReportKeepsTheLeaseUntilTheRealHostWorkTicketCloses()
    {
        var host = new Host(Production.Value, InlineUi());
        var frozen = Target();
        IDisposable? ticket = null;
        RunTerminationFence? observedFence = null;
        try
        {
            var report = host.Run(frozen, Request(frozen), work: (run, _, fence) =>
            {
                observedFence = fence;
                ticket = fence.AcquireWork();
                return ExecutionReport.Succeeded(run.RunId);
            });
            Assert.Equal(ExecutionStatus.Succeeded, report.Status);
            Assert.NotNull(observedFence);
            Assert.False(observedFence.IsCompleted);
            Assert.True(host.Leases.IsHeld(Key(frozen)));
            Assert.Equal(SkillErrorCodes.TargetAiMoGHBusy, host.Run(frozen, Request(frozen)).ErrorCode);
            ticket!.Dispose();
            await observedFence.Completion.WaitAsync(Budget);
            // The fence publishes completion before its release continuation is dispatched.
            await Task.Run(() => Assert.True(SpinWait.SpinUntil(() => host.Leases.ActiveCount == 0, Budget)));
            AssertReleasedAndReusable(host, frozen);
        }
        finally { ticket?.Dispose(); }
    }

    static async Task<(bool OwnerHeldLease, bool BusyBeforeUi, int UiPosts)> ObserveContender(Type type)
    {
        var ui = new QueuedUi();
        var host = new Host(type, ui.Dispatcher);
        var firstTarget = Target();
        var secondTarget = firstTarget.WithGeneration(0);
        secondTarget.InstanceId = Guid.NewGuid();
        Task<ExecutionReport> owner = Task.Run(() => host.Run(firstTarget, Request(firstTarget)));
        Task<ExecutionReport>? contender = null;
        try
        {
            await ui.FirstPost.Task.WaitAsync(Budget);
            bool held = host.Leases.IsHeld(Key(firstTarget));
            contender = Task.Run(() => host.Run(secondTarget, Request(secondTarget)));
            Task completed = await Task.WhenAny(contender, ui.SecondPost.Task).WaitAsync(Budget);
            bool busy = completed == contender
                && (await contender).ErrorCode == SkillErrorCodes.TargetAiMoGHBusy;
            int posts = ui.PostCount;
            ui.Release();
            await Task.WhenAll(owner, contender).WaitAsync(Budget);
            if (busy) Assert.Equal(ExecutionStatus.Succeeded, owner.Result.Status);
            Assert.Equal(0, host.Leases.ActiveCount);
            return (held, busy, posts);
        }
        finally
        {
            ui.Release();
            await Settle(owner);
            if (contender != null) await Settle(contender);
        }
    }

    static async Task Settle(Task task)
    {
        try { await task.WaitAsync(Budget); }
        catch (Exception) when (task.IsCompleted) { /* Observe an expected failure during cleanup. */ }
    }

    static void AssertReleasedAndReusable(Host host, SkillRunTargetInfo frozen)
    {
        Assert.False(host.Leases.IsHeld(Key(frozen)));
        Assert.Equal(0, host.Leases.ActiveCount);
        Assert.Equal(ExecutionStatus.Succeeded, host.Run(frozen, Request(frozen)).Status);
        Assert.Equal(0, host.Leases.ActiveCount);
    }

    static TargetKey Key(SkillRunTargetInfo target) => TargetKey.ForRun(TargetScope.GhComponent, target.DocumentId);
    static SkillRunTargetInfo Target() => new()
    {
        RhinoDocumentId = Guid.NewGuid(), DocumentId = Guid.NewGuid(), InstanceId = Guid.NewGuid(),
    };
    static ExecutionRequest Request(SkillRunTargetInfo target, bool codeLane = true) => new()
    {
        RunId = Guid.NewGuid(), DeadlineUtc = DateTimeOffset.UtcNow.AddMinutes(1),
        Kind = codeLane ? ExecutionKind.CSharpCode : ExecutionKind.Operation,
        Scope = codeLane ? TargetScope.GhComponent : TargetScope.GhDocument,
        Target = new SkillRunTargetSelector
        {
            Kind = TargetKind.Grasshopper, DocumentId = target.DocumentId,
            RhinoDocumentId = target.RhinoDocumentId, InstanceId = target.InstanceId,
        },
    };
    static IUiDispatcher InlineUi() => new UiDispatcher(action => action(), () => true);
    static IUiDispatcher DispatchThatThrows() => new UiDispatcher(
        _ => throw new InvalidOperationException("Unexpected UI dispatch"), () => false);

    sealed class SwitchableUi
    {
        public bool Fail;
        public IUiDispatcher Dispatcher => new UiDispatcher(action =>
        {
            if (Fail) throw new InvalidOperationException("UI dispatch failure");
            action();
        }, () => false);
    }

    sealed class QueuedUi
    {
        readonly object gate = new();
        readonly Queue<Action> queued = new();
        bool released;
        int posts;
        public readonly TaskCompletionSource FirstPost = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public readonly TaskCompletionSource SecondPost = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public IUiDispatcher Dispatcher => new UiDispatcher(Post, () => false);
        public int PostCount => Volatile.Read(ref posts);
        void Post(Action action)
        {
            lock (gate)
            {
                if (!released)
                {
                    queued.Enqueue(action);
                    if (++posts == 1) FirstPost.TrySetResult();
                    else SecondPost.TrySetResult();
                    return;
                }
            }
            action();
        }
        public void Release()
        {
            Action[] callbacks;
            lock (gate)
            {
                released = true;
                callbacks = queued.ToArray();
                queued.Clear();
            }
            foreach (Action callback in callbacks) callback();
        }
    }

    delegate ExecutionReport Admission(SkillRunTargetInfo target, TargetScope scope, ExecutionRequest request,
        CancellationToken token, Func<SkillRunTargetInfo>? read,
        Func<ExecutionRequest, CancellationToken, RunTerminationFence, ExecutionReport> work);

    sealed class Host
    {
        readonly Admission admission;
        public readonly TargetLeaseRegistry Leases = new();
        public Host(Type type, IUiDispatcher dispatcher,
            Func<ExecutionRequest, CancellationToken, ExecutionReport>? operation = null)
        {
            operation ??= (request, _) => ExecutionReport.Succeeded(request.RunId);
            object instance = Activator.CreateInstance(type, Leases, dispatcher, operation)!;
            admission = type.GetMethod("Run")!.CreateDelegate<Admission>(instance);
        }
        public ExecutionReport Run(SkillRunTargetInfo target, ExecutionRequest request,
            CancellationToken token = default, bool hasRunner = true, Func<SkillRunTargetInfo>? read = null,
            Func<ExecutionRequest, CancellationToken, RunTerminationFence, ExecutionReport>? work = null)
            => admission(target, hasRunner ? TargetScope.GhComponent : TargetScope.GhDocument, request, token,
                hasRunner ? read ?? (() => target) : null,
                work ?? ((run, _, _) => ExecutionReport.Succeeded(run.RunId)));
    }

    static Type CompileHost(bool moveLiveValidationBeforeAdmission)
    {
        string production = File.ReadAllText(RepoLayout.Resolve("Grasshopper/Pipeline/SessionHost.cs"));
        var session = CSharpSyntaxTree.ParseText(production).GetRoot().DescendantNodes()
            .OfType<ClassDeclarationSyntax>().Single(type => type.Identifier.ValueText == "SessionHost");
        MethodDeclarationSyntax Method(string name) => session.Members.OfType<MethodDeclarationSyntax>()
            .Single(method => method.Identifier.ValueText == name);
        var execute = Method("ExecuteRun");
        if (moveLiveValidationBeforeAdmission)
        {
            var owned = execute.Body!.Statements.OfType<TryStatementSyntax>().Single();
            var live = owned.Block.Statements.OfType<IfStatementSyntax>()
                .Single(statement => statement.Condition.ToString() == "runner != null");
            var changed = execute.Body.ReplaceNode(owned, owned.WithBlock(owned.Block.WithStatements(owned.Block.Statements.Remove(live))));
            int keyIndex = changed.Statements.IndexOf(changed.Statements.OfType<LocalDeclarationStatementSyntax>()
                .Single(statement => statement.Declaration.Type.ToString() == "TargetKey"));
            execute = execute.WithBody(changed.WithStatements(changed.Statements.Insert(keyIndex, live)));
        }
        string source = $$"""
            using System;
            using System.Threading;
            using AiMo.Common.Execution;
            using AiMo.Common.Targeting;
            using AiMo.Common.Threading;
            public sealed class AdmissionHarness
            {
                readonly TargetLeaseRegistry leases;
                readonly UiEndpoint GhUiThread;
                readonly OperationEndpoints Operations;
                public AdmissionHarness(TargetLeaseRegistry registry, IUiDispatcher ui,
                    Func<ExecutionRequest, CancellationToken, ExecutionReport> operation)
                {
                    leases = registry;
                    GhUiThread = new UiEndpoint { Dispatcher = ui };
                    Operations = new OperationEndpoints { GhOperations = new OperationEndpoint { Handler = operation } };
                }
                public ExecutionReport Run(SkillRunTargetInfo target, TargetScope scope, ExecutionRequest request,
                    CancellationToken token, Func<SkillRunTargetInfo> read,
                    Func<ExecutionRequest, CancellationToken, RunTerminationFence, ExecutionReport> work)
                    => ExecuteRun(read == null ? null : new ScriptRunner { Read = read, Work = work }, target, scope, request, token);
                {{execute.ToFullString()}}
                {{Method("LeaseKeyFor").ToFullString()}}
            }
            public sealed class ScriptRunner
            {
                public Func<SkillRunTargetInfo> Read;
                public Func<ExecutionRequest, CancellationToken, RunTerminationFence, ExecutionReport> Work;
                public SkillRunTargetInfo CurrentTarget => Read();
                public ExecutionReport RunSkill(ExecutionRequest request, CancellationToken token, RunTerminationFence fence)
                    => Work(request, token, fence);
            }
            public sealed class UiEndpoint { public IUiDispatcher Dispatcher; }
            public sealed class OperationEndpoints { public OperationEndpoint GhOperations; }
            public sealed class OperationEndpoint
            {
                public Func<ExecutionRequest, CancellationToken, ExecutionReport> Handler;
                public ExecutionReport Execute(ExecutionRequest request, CancellationToken token) => Handler(request, token);
            }
            """;
        var references = SkillCompilationReferences.RuntimeCorePaths()
            .Append(typeof(ExecutionRequest).Assembly.Location).Append(typeof(TargetLeaseRegistry).Assembly.Location)
            .Distinct(StringComparer.OrdinalIgnoreCase).Select(path => MetadataReference.CreateFromFile(path));
        var compilation = CSharpCompilation.Create("GhAdmissionFixture_" + Guid.NewGuid().ToString("N"),
            [CSharpSyntaxTree.ParseText(source)], references, new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
        using var assembly = new MemoryStream();
        var emitted = compilation.Emit(assembly);
        Assert.True(emitted.Success, string.Join(Environment.NewLine, emitted.Diagnostics));
        return Assembly.Load(assembly.ToArray()).GetType("AdmissionHarness", throwOnError: true)!;
    }
}
