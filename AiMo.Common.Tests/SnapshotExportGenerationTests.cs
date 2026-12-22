// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using Newtonsoft.Json.Linq;
using Xunit;

namespace AiMo.Common.Tests;

/// <summary>
/// Rhino <c>export_snapshot</c> is read-only, so OperationHost does not check its generation; the handler calls
/// <see cref="DocumentLifecyclePolicy.RequireExactGeneration"/> itself. These pin that the check refuses a stale
/// generation before any write, exports the current version when none is supplied, and that the refusal carries the repairable TargetGenerationMismatch code
/// (the Rhino handler itself only runs on a real host).
/// </summary>
public class SnapshotExportGenerationTests
{
    public sealed class Parameters { }
    public sealed class Context { public long Expected; public int Writes; }
    public sealed class Result { public int Writes { get; set; } }
    sealed class Adapter : IOperationHostAdapter<Context>
    {
        public readonly Context Context = new();
        public void InvokeOnHostThread(Action action) => action();
        public bool TryResolveTarget(ExecutionRequest request, CancellationToken cancellation, out Context context, out string code, out string detail)
        { Context.Expected = request.ExpectedGeneration; context = Context; code = detail = ""; return true; }
        public IReadOnlyCollection<Guid> SnapshotObjectIds(Context context) => Array.Empty<Guid>();
        public IOperationUndoScope? BeginUndo(Context context, Guid runId, string label) => null;
        public GroundingSummary? CaptureGrounding(Context context, GroundingMode mode, EffectSet? effects) => null;
        public long CurrentGeneration(Context context) => 3;
        public void AdvanceGeneration(Context context) { }
        public void BeginInPlaceTracking(Context context) { }
        public bool HasInPlaceChanges(Context context) => false;
    }

    static ExecutionReport Run(long expectedGeneration, Adapter adapter)
    {
        var catalog = new OperationCatalog<Context>();
        catalog.Register<Parameters, Result>("export_snapshot", "1.0.0", TargetScopeSelector.RhinoDocument,
            OperationMutability.ReadOnly, (context, _) =>
            {
                DocumentLifecyclePolicy.RequireExactGeneration(context.Expected, 3);
                return new Result { Writes = ++context.Writes };
            });
        return new OperationHost<Context>(catalog, adapter).Execute(new ExecutionRequest
        {
            RunId = Guid.NewGuid(), Kind = ExecutionKind.Operation, Scope = TargetScope.RhinoDocument,
            OperationName = "export_snapshot", OperationVersion = "1.0.0", ExpectedGeneration = expectedGeneration,
            Parameters = new JObject(),
        }, CancellationToken.None);
    }

    [Theory]
    [InlineData(2)]
    [InlineData(4)]
    public void AStaleGeneration_IsRefusedBeforeWriting(long expected)
    {
        var adapter = new Adapter();
        ExecutionReport report = Run(expected, adapter);
        Assert.False(report.Success);
        Assert.Equal(SkillErrorCodes.TargetGenerationMismatch, report.ErrorCode);
        Assert.Equal(0, adapter.Context.Writes);
    }

    [Fact]
    public void AMissingGeneration_ExportsTheCurrentVersion()
    {
        var adapter = new Adapter();
        Assert.True(Run(0, adapter).Success);
        Assert.Equal(1, adapter.Context.Writes);
    }

    [Fact]
    public void TheExactGeneration_Exports()
    {
        var adapter = new Adapter();
        ExecutionReport report = Run(3, adapter);
        Assert.True(report.Success, report.ErrorCode);
        Assert.Equal(1, adapter.Context.Writes);
    }

    /// <summary>
    /// The Rhino handler only compiles against RhinoCommon, so pin its load-bearing lines by source: the copy never
    /// repoints the open document, it checks the generation, and it never overwrites.
    /// </summary>
    [Fact]
    public void TheRhinoExport_WritesACopyWithoutRepointingTheDocument()
    {
        string text = File.ReadAllText(AiMo.TestSupport.RepoLayout.Resolve("Rhino/Operations/DocumentLifecycleOperations.cs"));
        int start = text.IndexOf("static SnapshotResult ExportSnapshot(", StringComparison.Ordinal);
        Assert.True(start >= 0, "export_snapshot handler not found.");
        int end = text.IndexOf("static void TryDelete(", start, StringComparison.Ordinal);
        string body = text.Substring(start, end - start);
        Assert.Contains("UpdateDocumentPath = false", body);
        Assert.DoesNotContain("UpdateDocumentPath = true", body);
        Assert.Contains("DocumentLifecyclePolicy.RequireExactGeneration(", body);
        Assert.Contains("File.Exists(path)) throw", body);
        Assert.Contains("\"export_snapshot\", \"1.0.0\", OperationMutability.ReadOnly", text);
    }

    [Fact]
    public void OtherHandlerFailures_KeepTheGenericCode()
    {
        var catalog = new OperationCatalog<Context>();
        catalog.Register<Parameters, Result>("export_snapshot", "1.0.0", TargetScopeSelector.RhinoDocument,
            OperationMutability.ReadOnly, (_, _) => throw new InvalidOperationException("Rhino refused to write the snapshot."));
        ExecutionReport report = new OperationHost<Context>(catalog, new Adapter()).Execute(new ExecutionRequest
        {
            RunId = Guid.NewGuid(), Kind = ExecutionKind.Operation, Scope = TargetScope.RhinoDocument,
            OperationName = "export_snapshot", OperationVersion = "1.0.0", ExpectedGeneration = 3, Parameters = new JObject(),
        }, CancellationToken.None);
        Assert.Equal(SkillErrorCodes.OperationExecutionFailed, report.ErrorCode);
    }
}
