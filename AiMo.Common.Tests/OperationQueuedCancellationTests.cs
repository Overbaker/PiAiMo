// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using Newtonsoft.Json.Linq;
using Xunit;

namespace AiMo.Common.Tests;

public class OperationQueuedCancellationTests
{
    public sealed class Parameters { }
    public sealed class Context { public int Mutations; }

    sealed class QueuedAdapter : IOperationHostAdapter<Context>
    {
        public readonly Context Context = new();
        public readonly TaskCompletionSource<bool> Queued = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public readonly ManualResetEventSlim Continue = new(false);
        public int Snapshots;
        public int Undos;
        public void InvokeOnHostThread(Action action)
        {
            Queued.TrySetResult(true);
            if (!Continue.Wait(TimeSpan.FromSeconds(5))) throw new TimeoutException("Test never released the UI queue.");
            action();
        }
        public bool TryResolveTarget(ExecutionRequest request, CancellationToken cancellation,
            out Context context, out string code, out string detail)
        {
            context = Context; code = detail = ""; return true;
        }
        public IReadOnlyCollection<Guid> SnapshotObjectIds(Context context) { Snapshots++; return Array.Empty<Guid>(); }
        public IOperationUndoScope? BeginUndo(Context context, Guid runId, string label) { Undos++; return null; }
        public GroundingSummary? CaptureGrounding(Context context, GroundingMode mode, EffectSet? effects) => null;
        public long CurrentGeneration(Context context) => 1;
        public void AdvanceGeneration(Context context) { }
        public void BeginInPlaceTracking(Context context) { }
        public bool HasInPlaceChanges(Context context) => context.Mutations > 0;
    }

    [Fact]
    public async Task CancelledWhileQueuedNeverEntersHandlerOrOpensUndo()
    {
        var catalog = new OperationCatalog<Context>();
        catalog.Register<Parameters, int>("queued_mutation", "1.0.0", TargetScopeSelector.GhDocument,
            OperationMutability.Mutating, (context, _) => ++context.Mutations);
        var adapter = new QueuedAdapter();
        var host = new OperationHost<Context>(catalog, adapter);
        using var cancellation = new CancellationTokenSource();
        Task<ExecutionReport> work = Task.Run(() => host.Execute(new ExecutionRequest
        {
            RunId = Guid.NewGuid(), Kind = ExecutionKind.Operation, Scope = TargetScope.GhDocument,
            OperationName = "queued_mutation", OperationVersion = "1.0.0", Parameters = new JObject(),
            ExpectedGeneration = 1,
        }, cancellation.Token));
        try
        {
            await adapter.Queued.Task.WaitAsync(TimeSpan.FromSeconds(5));
            cancellation.Cancel();
        }
        finally { adapter.Continue.Set(); }
        ExecutionReport report = await work.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Equal(ExecutionStatus.Cancelled, report.Status);
        Assert.Equal(0, adapter.Context.Mutations);
        Assert.Equal(0, adapter.Snapshots);
        Assert.Equal(0, adapter.Undos);
        adapter.Continue.Dispose();
    }
}
