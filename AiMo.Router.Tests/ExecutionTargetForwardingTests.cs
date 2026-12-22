// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using AiMo.Router.Core;
using AiMo.Router.Tests.Support;

namespace AiMo.Router.Tests;

public class ExecutionTargetForwardingTests
{
    const string GrasshopperCode = """
using AiMoCore;

public class Script_Instance : GHCSharpScriptInstance
{
    public override void SolveInstance()
    {
        Result = true;
    }
}
""";

    [Theory]
    [InlineData(TargetScope.GhComponent)]
    [InlineData(TargetScope.RhinoDocument)] // Omitted scope is inferred when the GH code session is opened.
    public async Task GrasshopperCode_ForwardsTheSessionScopeAndAllTargetIds(TargetScope requestedScope)
    {
        var sessionTarget = new SkillRunTargetInfo
        {
            RhinoDocumentId = Guid.NewGuid(),
            DocumentId = Guid.NewGuid(),
            InstanceId = Guid.NewGuid(),
            DocumentName = "frozen canvas",
            ComponentName = "frozen component",
        };
        var host = new FakeHostTransport { ResolvedTarget = sessionTarget };
        ExecutionRequest? forwarded = null;
        host.Execute = (request, _) =>
        {
            forwarded = request;
            return Task.FromResult(ExecutionReport.Succeeded(request.RunId));
        };
        using var router = new RouterExecutionService(host, new FakeScriptCompiler());
        router.Lifecycle.TryBeginListening();
        SkillRunRequest request = Requests.Code(code: GrasshopperCode);
        request.Kind = ExecutionKind.GhCode;
        request.Scope = requestedScope;
        request.Target = new SkillRunTargetSelector { Kind = TargetKind.Grasshopper };

        ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

        Assert.True(report.Success, report.ErrorCode + " " + report.ErrorDetail);
        Assert.NotNull(forwarded);
        Assert.Equal(ExecutionKind.GhCode, forwarded.Kind);
        Assert.Equal(TargetKind.Grasshopper, forwarded.Target.Kind);
        Assert.Equal(sessionTarget.RhinoDocumentId, forwarded.Target.RhinoDocumentId);
        Assert.Equal(sessionTarget.DocumentId, forwarded.Target.DocumentId);
        Assert.Equal(sessionTarget.InstanceId, forwarded.Target.InstanceId);
        Assert.Equal(sessionTarget.DocumentName, forwarded.Target.DocumentName);
        Assert.Equal(sessionTarget.ComponentName, forwarded.Target.ComponentName);
        Assert.Equal(TargetScope.GhComponent, forwarded.Scope);
    }
}
