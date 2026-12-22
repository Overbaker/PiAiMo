// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using AiMo.Common.Operations;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Tests;

public class OperationRefusalTests
{
    public sealed class Parameters { }
    sealed class Adapter : IOperationHostAdapter<object>
    {
        public void InvokeOnHostThread(Action action) => action();
        public bool TryResolveTarget(ExecutionRequest request, CancellationToken cancellation, out object context, out string code, out string detail)
        { context = new object(); code = detail = ""; return true; }
        public IReadOnlyCollection<Guid> SnapshotObjectIds(object context) => Array.Empty<Guid>();
        public IOperationUndoScope? BeginUndo(object context, Guid runId, string label) => null;
        public GroundingSummary? CaptureGrounding(object context, GroundingMode mode, EffectSet? effects) => null;
        public long CurrentGeneration(object context) => 1;
        public void AdvanceGeneration(object context) => throw new Exception("Read-only refusal must not advance");
        public void BeginInPlaceTracking(object context) { }
        public bool HasInPlaceChanges(object context) => false;
    }
    [Fact]
    public void TagBatchWithoutDedicatedUndoNeverInvokesHandler()
    {
        bool invoked = false;
        var catalog = new OperationCatalog<object>();
        catalog.Register<Parameters, int>("set_object_user_strings", "1.0.0", TargetScopeSelector.RhinoDocument,
            OperationMutability.Mutating, (_, _) => { invoked = true; return 1; });
        var report = new OperationHost<object>(catalog, new Adapter()).Execute(new ExecutionRequest {
            RunId = Guid.NewGuid(), Kind = ExecutionKind.Operation, Scope = TargetScope.RhinoDocument,
            OperationName = "set_object_user_strings", OperationVersion = "1.0.0", Parameters = new JObject()
        }, CancellationToken.None);
        Assert.False(invoked);
        Assert.False(report.Success);
        Assert.Equal("tag_objects_undo_required", report.ErrorCode);
    }
    [Theory]
    [InlineData(true, "gh_preview_document_inactive")]
    [InlineData(false, "OperationExecutionFailed")]
    public void OnlyExplicitRefusalsExposeTheirCode(bool explicitRefusal, string expected)
    {
        var catalog = new OperationCatalog<object>();
        catalog.Register<Parameters, int>("gh_capture_preview", "1.1.0", TargetScopeSelector.GhDocument,
            OperationMutability.ReadOnly, (_, _) => throw (explicitRefusal
                ? new OperationRefusalException("gh_preview_document_inactive", "Activate the bound document")
                : new InvalidOperationException("gh_preview_document_inactive")));
        var report = new OperationHost<object>(catalog, new Adapter()).Execute(new ExecutionRequest {
            RunId = Guid.NewGuid(), Kind = ExecutionKind.Operation, Scope = TargetScope.GhDocument,
            OperationName = "gh_capture_preview", OperationVersion = "1.1.0", Parameters = new JObject()
        }, CancellationToken.None);
        Assert.False(report.Success);
        Assert.Equal(expected, report.ErrorCode);
    }
}
