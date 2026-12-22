// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using Newtonsoft.Json.Linq;
using Xunit;

namespace AiMo.Common.Tests;

public class FirstSaveRecoveryTests
{
    public sealed class Parameters { }
    public sealed class Context { public int Writes; }
    sealed class Adapter : IOperationHostAdapter<Context>
    {
        public readonly Context Context = new();
        public void InvokeOnHostThread(Action action) => action();
        public bool TryResolveTarget(ExecutionRequest request, CancellationToken cancellation, out Context context, out string code, out string detail)
        { context = Context; code = detail = ""; return true; }
        public IReadOnlyCollection<Guid> SnapshotObjectIds(Context context) => Array.Empty<Guid>();
        public IOperationUndoScope? BeginUndo(Context context, Guid runId, string label) => null;
        public GroundingSummary? CaptureGrounding(Context context, GroundingMode mode, EffectSet? effects) => null;
        public long CurrentGeneration(Context context) => 1;
        public void AdvanceGeneration(Context context) { }
        public void BeginInPlaceTracking(Context context) { }
        public bool HasInPlaceChanges(Context context) => context.Writes > 0;
    }
    [Theory]
    [InlineData(false, "DocumentSaveAsRequired")]
    [InlineData(true, "OperationExecutionFailed")]
    public void OnlyTheFirstSavePreconditionEmitsARepairableCode(bool generic, string expected)
    {
        var catalog = new OperationCatalog<Context>();
        catalog.Register<Parameters, int>("gh_save_document", "1.1.0", TargetScopeSelector.GhDocument,
            OperationMutability.Mutating, (context, _) =>
            {
                if (generic) throw new InvalidOperationException("This definition has never been saved; use gh_save_document with a path.");
                DocumentLifecyclePolicy.RequireSavedBefore("", "gh_save_document", "definition");
                return ++context.Writes;
            });
        var adapter = new Adapter();
        var host = new OperationHost<Context>(catalog, adapter);
        var report = host.Execute(new ExecutionRequest { RunId = Guid.NewGuid(), Kind = ExecutionKind.Operation,
            Scope = TargetScope.GhDocument, OperationName = "gh_save_document", OperationVersion = "1.1.0",
            ExpectedGeneration = 1, Parameters = new JObject() }, CancellationToken.None);
        Assert.False(report.Success);
        Assert.Equal(expected, report.ErrorCode);
        Assert.Equal(0, adapter.Context.Writes);
    }
}
