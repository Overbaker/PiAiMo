// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Common.Router;
using AiMo.Common.Session;
using AiMo.Common.Transport;
using AiMo.Router.Core;
using AiMo.Router.Core.Abstractions;
using AiMo.Router.NamedPipes;
using AiMo.Router.Tests.Support;

namespace AiMo.Router.Tests;

/// <summary>
/// host-integration 12.1 (audit I3): <c>DescribeLane</c> forwards to the named instance's endpoint for that lane and
/// answers with its catalog; failures keep stable codes; the verb takes exactly one payload.
/// </summary>
public class DescribeLaneTests
{
    sealed class LaneTransport : IHostTransport
    {
        public readonly List<(HostEndpoint Endpoint, string Lane)> Asked = new();
        public Func<string, LaneDescription> Answer { get; set; } = lane => LaneDescription.Of(new CapabilityCatalog { CatalogHash = "sha256:" + lane });

        public Task<IHostControlSession> BeginSessionAsync(HostSessionRequest request, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("DescribeLane must not open a session.");

        public Task<CancelRunOutcome> CancelRunAsync(HostEndpoint endpoint, Guid runId, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("DescribeLane must not cancel.");

        public Task<HostReachability> ProbeAsync(HostEndpoint endpoint, CancellationToken cancellationToken) =>
            Task.FromResult(HostReachability.Responsive);

        public Task<LaneDescription> DescribeLaneAsync(HostEndpoint endpoint, string lane, CancellationToken cancellationToken)
        {
            Asked.Add((endpoint, lane));
            return Task.FromResult(Answer(lane));
        }
    }

    static (RouterExecutionService Router, LaneTransport Transport, Dispatch.RouterRequestDispatcher Dispatcher) Build()
    {
        var transport = new LaneTransport();
        var router = new RouterExecutionService(transport, new FakeScriptCompiler());
        router.Lifecycle.TryBeginListening();
        return (router, transport, new Dispatch.RouterRequestDispatcher(router, new FakeHostDiscovery()));
    }

    static RouterRequestFrame Frame(Guid host, string lane) => new()
    {
        V = RouterControlPipeProtocol.Version,
        Verb = RouterControlPipeProtocol.DescribeLaneVerb,
        RequestId = Guid.NewGuid(),
        DescribeLane = new RouterDescribeLaneRequest { HostInstanceId = host, Lane = lane },
    };

    [Theory]
    [InlineData(HostLaneNames.Rhino, ControlTarget.Rhino)]
    [InlineData(HostLaneNames.Grasshopper, ControlTarget.Grasshopper)]
    public async Task TheNamedInstanceEndpointOfThatLaneAnswers(string lane, ControlTarget endpoint)
    {
        (RouterExecutionService router, LaneTransport transport, var dispatcher) = Build();
        using (router)
        {
            Guid host = Guid.NewGuid();
            RouterResponseFrame response = await dispatcher.DispatchAsync(Frame(host, lane), CancellationToken.None);
            Assert.Equal(RouterResponseKind.Status, response.Kind);
            Assert.Equal("sha256:" + lane, response.Capabilities!.CatalogHash);
            Assert.Equal(new HostEndpoint(endpoint, host), Assert.Single(transport.Asked).Endpoint);
        }
    }

    [Fact]
    public async Task MissingInstanceUnknownLaneAndExtraPayloadAreRefusedBeforeAnyHostCall()
    {
        (RouterExecutionService router, LaneTransport transport, var dispatcher) = Build();
        using (router)
        {
            RouterResponseFrame noHost = await dispatcher.DispatchAsync(Frame(Guid.Empty, HostLaneNames.Rhino), CancellationToken.None);
            Assert.Equal(SkillErrorCodes.HostInstanceNotFound, noHost.Code);
            RouterResponseFrame badLane = await dispatcher.DispatchAsync(Frame(Guid.NewGuid(), "AiMo.Other"), CancellationToken.None);
            Assert.Equal(SkillErrorCodes.InvalidRequest, badLane.Code);
            RouterRequestFrame extra = Frame(Guid.NewGuid(), HostLaneNames.Rhino);
            extra.RunId = Guid.NewGuid();
            Assert.Equal(SkillErrorCodes.InvalidRequest, (await dispatcher.DispatchAsync(extra, CancellationToken.None)).Code);
            RouterRequestFrame none = Frame(Guid.NewGuid(), HostLaneNames.Rhino);
            none.DescribeLane = null;
            Assert.Equal(SkillErrorCodes.InvalidRequest, (await dispatcher.DispatchAsync(none, CancellationToken.None)).Code);
            Assert.Empty(transport.Asked);
        }
    }

    [Fact]
    public async Task PayloadlessVerbsRefuseADescribeLanePayload()
    {
        (RouterExecutionService router, _, var dispatcher) = Build();
        using (router)
        {
            RouterRequestFrame status = Frame(Guid.NewGuid(), HostLaneNames.Rhino);
            status.Verb = RouterControlPipeProtocol.StatusVerb;
            Assert.Equal(SkillErrorCodes.InvalidRequest, (await dispatcher.DispatchAsync(status, CancellationToken.None)).Code);
        }
    }

    [Fact]
    public async Task HostFailuresKeepTheirStableCodes()
    {
        (RouterExecutionService router, LaneTransport transport, var dispatcher) = Build();
        using (router)
        {
            transport.Answer = _ => LaneDescription.Failed(ControlPipeProtocol.StatusLaneNotRegistered, "not loaded");
            RouterResponseFrame response = await dispatcher.DispatchAsync(Frame(Guid.NewGuid(), HostLaneNames.Grasshopper), CancellationToken.None);
            Assert.Equal(RouterResponseKind.Error, response.Kind);
            Assert.Equal(ControlPipeProtocol.StatusLaneNotRegistered, response.Code);
        }
    }

    [Fact]
    public void TheNamedPipeTransportMapsHostRepliesToStableCodes()
    {
        var catalog = new CapabilityCatalog { CatalogHash = "sha256:x" };
        string ready = ControlJson.Serialize(new ControlResponseFrame { V = ControlPipeProtocol.Version, Kind = ControlPipeProtocol.StatusKind, Code = ControlPipeProtocol.StatusReady, Catalog = catalog });
        Assert.Equal("sha256:x", NamedPipeHostTransport.InterpretDescribeLane(ready).Catalog!.CatalogHash);
        // A host that predates the verb answers UnknownRequest: that is a version gap, not a fault.
        Assert.Equal(SkillErrorCodes.HostVersionUnsupported,
            NamedPipeHostTransport.InterpretDescribeLane(ControlPipeProtocol.BuildErrorResponse(ControlPipeProtocol.StatusUnknownRequest, "x")).Code);
        Assert.Equal(ControlPipeProtocol.StatusLaneNotRegistered,
            NamedPipeHostTransport.InterpretDescribeLane(ControlPipeProtocol.BuildErrorResponse(ControlPipeProtocol.StatusLaneNotRegistered, "x")).Code);
        Assert.Equal(SkillErrorCodes.HostProtocolViolation, NamedPipeHostTransport.InterpretDescribeLane("{}").Code);
    }

    /// <summary>A transport that was never taught the verb answers like an older host would.</summary>
    [Fact]
    public async Task TransportsWithoutTheVerbAnswerHostVersionUnsupported()
    {
        IHostTransport legacy = new FakeHostTransport();
        LaneDescription answer = await legacy.DescribeLaneAsync(new HostEndpoint(ControlTarget.Rhino, Guid.NewGuid()), HostLaneNames.Rhino, CancellationToken.None);
        Assert.Null(answer.Catalog);
        Assert.Equal(SkillErrorCodes.HostVersionUnsupported, answer.Code);
    }

    /// <summary>Both host endpoints answer the verb through the shared builder (source guard: no Windows host here).</summary>
    [Theory]
    [InlineData("AiMo.Rhino")]
    [InlineData("AiMo.Grasshopper")]
    public void BothHostEndpointsHandleDescribeLane(string project)
    {
        string source = File.ReadAllText(Path.Combine(AiMo.TestSupport.RepoLayout.Root, project, "Pipeline", "ControlPipeServer.cs"));
        Assert.Contains("case ControlPipeProtocol.DescribeLaneVerb:", source, StringComparison.Ordinal);
        Assert.Contains("ControlPipeProtocol.BuildDescribeLaneResponse(frame.Lane)", source, StringComparison.Ordinal);
    }
}
