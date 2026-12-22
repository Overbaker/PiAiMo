// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Execution;
using AiMo.Common.Router;
using AiMo.Common.Targeting;
using AiMo.Router.Core;
using AiMo.Router.Core.Runs;
using AiMo.Router.Core.Sequence;
using AiMo.Router.Tests.Support;
using Xunit;

namespace AiMo.Router.Tests;

/// <summary>
/// host-integration 9.2 (user decision Q2, 2026-09-25): <c>KeepInputs</c> is one envelope field on the operation
/// lane instead of a parameter repeated on ten operations. The Router passes it through unchanged, keeps it out of
/// the digest (and off the wire) when it is not supplied, and refuses it where there are no input objects (code).
/// </summary>
public class OperationKeepInputsTests
{
    static (RouterExecutionService Router, FakeHostTransport Host) Build()
    {
        var host = new FakeHostTransport();
        var router = new RouterExecutionService(host, new FakeScriptCompiler(), new RouterRunRegistry(16), timeouts: TestTimeouts.Fast);
        router.Lifecycle.TryBeginListening();
        return (router, host);
    }

    [Theory]
    [InlineData(null)]
    [InlineData(true)]
    [InlineData(false)]
    public async Task KeepInputs_ReachesTheHostExactlyAsSent(bool? keepInputs)
    {
        (RouterExecutionService router, FakeHostTransport host) = Build();
        using (router)
        {
            ExecutionRequest? seen = null;
            Func<ExecutionRequest, CancellationToken, Task<ExecutionReport>> succeed = host.Execute;
            host.Execute = (request, cancellation) =>
            {
                seen = request;
                return succeed(request, cancellation);
            };
            SkillRunRequest run = Requests.Operation("describe_capabilities");
            run.KeepInputs = keepInputs;

            ExecutionReport report = await router.ExecuteAsync(run, CancellationToken.None);

            Assert.True(report.Success, report.ErrorCode + " " + report.ErrorDetail);
            Assert.Equal(keepInputs, seen!.KeepInputs);
        }
    }

    [Fact]
    public async Task KeepInputs_IsRefusedOnTheCodeLane()
    {
        (RouterExecutionService router, FakeHostTransport host) = Build();
        using (router)
        {
            SkillRunRequest run = Requests.Code();
            run.KeepInputs = false;

            ExecutionReport report = await router.ExecuteAsync(run, CancellationToken.None);

            Assert.Equal(SkillErrorCodes.InvalidRequest, report.ErrorCode);
            Assert.Equal(0, host.OpenedSessions);
        }
    }

    [Fact]
    public void TheDigest_IsUnchangedWhenKeepInputsIsOmitted_AndDistinguishesEachValue()
    {
        SkillRunRequest request = Requests.Operation("describe_capabilities");
        string omitted = RouterRequestDigest.Of(request);
        // Same request serialized and read back: the omitted field stays omitted, so the digest is stable.
        SkillRunRequest roundTripped = AiMo.Common.Transport.ControlJson.Deserialize<SkillRunRequest>(
            AiMo.Common.Transport.ControlJson.Serialize(request))!;
        Assert.Equal(omitted, RouterRequestDigest.Of(roundTripped));

        request.KeepInputs = true;
        string keep = RouterRequestDigest.Of(request);
        request.KeepInputs = false;
        string consume = RouterRequestDigest.Of(request);

        Assert.Equal(3, new HashSet<string> { omitted, keep, consume }.Count);
    }

    [Fact]
    public async Task ASequenceStepCarriesItsOwnKeepInputs_AndTheGenerationChainIsKept()
    {
        var seen = new List<SkillRunRequest>();
        SequenceStep consume = Requests.OperationStep("describe_capabilities");
        consume.KeepInputs = false;
        consume.ExpectedGeneration = 5;
        SequenceStep plain = Requests.OperationStep("describe_capabilities");
        plain.ExpectedGeneration = 5;
        var command = new SequenceCommand
        {
            RunId = Guid.NewGuid(),
            HostInstanceId = Guid.NewGuid(),
            AgentId = "test-agent",
            Steps = new[] { consume, plain },
            DeadlineUtc = DateTimeOffset.UtcNow.AddMinutes(1),
        };
        long generation = 5;

        SequenceResult result = await new SequenceRuntime((request, _) =>
        {
            seen.Add(request);
            ExecutionReport report = ExecutionReport.Succeeded(request.RunId);
            report.TargetInfo = new SkillRunTargetInfo { TargetGeneration = ++generation };
            return Task.FromResult(report);
        }).RunAsync(command, CancellationToken.None);

        Assert.True(result.Ok);
        Assert.False(seen[0].KeepInputs);
        Assert.Null(seen[1].KeepInputs);
        // 9.6 / P7: the second step is sent the generation the first step reported, not the stale baseline.
        Assert.Equal(5, seen[0].ExpectedGeneration);
        Assert.Equal(6, seen[1].ExpectedGeneration);

        string withKeep = RouterRequestDigest.Of(command);
        consume.KeepInputs = null;
        Assert.NotEqual(withKeep, RouterRequestDigest.Of(command));
    }

    [Fact]
    public void TheWireStep_OmitsKeepInputsWhenNotSupplied()
    {
        string omitted = AiMo.Common.Transport.ControlJson.Serialize(new RouterSequenceStep());
        Assert.DoesNotContain("KeepInputs", omitted, StringComparison.Ordinal);
        Assert.Contains("\"KeepInputs\":true",
            AiMo.Common.Transport.ControlJson.Serialize(new RouterSequenceStep { KeepInputs = true }), StringComparison.Ordinal);
        Assert.Equal("OperationKeepInputs", RouterStatus.OperationKeepInputsFeature);
    }
}
