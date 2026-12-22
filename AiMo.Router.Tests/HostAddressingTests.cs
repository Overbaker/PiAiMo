// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common;
using AiMo.Common.Execution;
using AiMo.Common.Router;
using AiMo.Common.Session;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Router.Core;
using AiMo.Router.Core.Abstractions;
using AiMo.Router.Dispatch;
using AiMo.Router.NamedPipes;
using AiMo.Router.Tests.Support;
using CsCheck;
using Xunit;

namespace AiMo.Router.Tests;

/// <summary>
/// 实例寻址(C1)。这里盯的是**一个否定性质**:请求指名一个实例,结果要么落在那个实例上,要么失败 ——
/// 永远不会安静地落到别的实例。这条一破,C1 就白做了,因为那正是它要消除的行为。
/// </summary>
public class HostAddressingTests
{
    static (RouterRequestDispatcher Dispatcher, RecordingTransport Host) Build(FakeHostDiscovery? discovery = null)
    {
        var host = new RecordingTransport();
        var router = new RouterExecutionService(host, new FakeScriptCompiler(), timeouts: TestTimeouts.Fast);
        router.Lifecycle.TryBeginListening();
        return (new RouterRequestDispatcher(router, discovery ?? new FakeHostDiscovery()), host);
    }

    static RouterRequestFrame ExecuteFrame(Guid hostInstanceId) => new()
    {
        V = RouterControlPipeProtocol.Version,
        Verb = RouterControlPipeProtocol.ExecuteVerb,
        RequestId = Guid.NewGuid(),
        Execute = new RouterExecuteRequest { Run = Requests.Code(hostInstanceId: hostInstanceId) },
    };

    /// <summary>
    /// PBT **P1 无回落**:无论在线实例有哪些,第二跳收到的端点恒等于请求指名的那一个。
    /// </summary>
    [Fact]
    public async Task TheSecondHopAlwaysGetsExactlyTheRequestedInstance()
    {
        foreach (Guid requested in Gen.Guid.Array[1, 6].Single().Distinct())
        {
            (RouterRequestDispatcher dispatcher, RecordingTransport host) = Build();
            await dispatcher.DispatchAsync(ExecuteFrame(requested), CancellationToken.None);

            Assert.All(host.OpenedEndpoints, endpoint => Assert.Equal(requested, endpoint.HostInstanceId));
        }
    }

    /// <summary>
    /// 只有一个实例在线时**也不**隐式选中它。这条是整条 C1 里最容易被"顺手优化"掉的 ——
    /// "反正只有一个,帮用户填上多友好" —— 而那恰好把随机落点从后门放回来。
    ///
    /// **包装变了,规则没变。** 这项校验从派发器下移到了 <c>RouterExecutionService</c>
    /// (它要先分类请求是否由 router 本地受理,而只有那一层持有本地目录)。
    /// 于是答案从一个 Error 帧变成一份**失败的终态报告** —— 稳定码与文案逐字不变,
    /// 而"绝不替调用方挑实例"这条性质原样成立:宿主端点依旧一个都没被打开。
    /// </summary>
    [Fact]
    public async Task AnEmptyInstanceIsRefused_EvenWhenExactlyOneIsLive()
    {
        var only = Guid.NewGuid();
        var discovery = new FakeHostDiscovery().Add(ControlTarget.Rhino, only);
        (RouterRequestDispatcher dispatcher, RecordingTransport host) = Build(discovery);

        RouterResponseFrame response =
            await dispatcher.DispatchAsync(ExecuteFrame(Guid.Empty), CancellationToken.None);

        Assert.Equal(RouterResponseKind.Result, response.Kind);
        Assert.False(response.Execution!.Success);
        Assert.Equal(SkillErrorCodes.HostInstanceNotFound, response.Execution.ErrorCode);
        Assert.Empty(host.OpenedEndpoints);
    }

    [Fact]
    public async Task ATargetHandleSuppliesTheInstanceWhenTheLegacyFullIdFieldIsEmpty()
    {
        (RouterRequestDispatcher dispatcher, RecordingTransport host) = Build();
        var embedded = new Guid("8f3c1a2b-1111-2222-3333-444444444444");
        RouterRequestFrame frame = ExecuteFrame(Guid.Empty);
        frame.Execute!.Run!.TargetRef = TargetHandle.Create(
            TargetKind.Rhino,
            embedded,
            Guid.Empty,
            Guid.Empty,
            new ControlSessionId("4d2e0b19111111111111111111111111")).Format();

        RouterResponseFrame response = await dispatcher.DispatchAsync(frame, CancellationToken.None);

        Assert.Equal(RouterResponseKind.Result, response.Kind);
        Assert.Single(host.OpenedEndpoints);
        Assert.Equal(AiMo.Common.ShortId.Of(embedded), host.OpenedEndpoints[0].HostInstanceShort);
    }

    /// <summary>取消必须发到**执行所在的那个实例**,否则它会安静地打在另一个进程上。</summary>
    [Fact]
    public async Task CancelReachesTheSameInstanceThatRan()
    {
        var requested = Guid.NewGuid();
        (RouterRequestDispatcher dispatcher, RecordingTransport host) = Build();
        host.CancelAfterOpen = true;

        await dispatcher.DispatchAsync(ExecuteFrame(requested), CancellationToken.None);

        Assert.All(host.CancelledEndpoints, endpoint => Assert.Equal(requested, endpoint.HostInstanceId));
    }

    /// <summary>PBT **P2 发现确定性**:实例集合不变时,两次枚举逐字段相同且顺序一致。</summary>
    [Fact]
    public async Task DiscoveryIsDeterministic()
    {
        var discovery = new FakeHostDiscovery()
            .Add(ControlTarget.Grasshopper, new Guid("ffffffff-0000-0000-0000-000000000000"))
            .Add(ControlTarget.Rhino, new Guid("00000000-0000-0000-0000-000000000001"));

        (RouterRequestDispatcher dispatcher, _) = Build(discovery);
        RouterRequestFrame frame = new()
        {
            V = RouterControlPipeProtocol.Version,
            Verb = RouterControlPipeProtocol.ListInstancesVerb,
            RequestId = Guid.NewGuid(),
        };

        RouterResponseFrame first = await dispatcher.DispatchAsync(frame, CancellationToken.None);
        RouterResponseFrame second = await dispatcher.DispatchAsync(frame, CancellationToken.None);

        Assert.Equal(
            first.Instances!.Select(i => (i.Kind, i.HostInstanceShort)),
            second.Instances!.Select(i => (i.Kind, i.HostInstanceShort)));
    }

    /// <summary>没有宿主在跑是正常状态,不是错误 —— 报错会逼调用方去分辨"查不到"与"真没有"。</summary>
    [Fact]
    public async Task ListingWithNoHostsIsAnEmptySetNotAnError()
    {
        (RouterRequestDispatcher dispatcher, _) = Build();

        RouterResponseFrame response = await dispatcher.DispatchAsync(new RouterRequestFrame
        {
            V = RouterControlPipeProtocol.Version,
            Verb = RouterControlPipeProtocol.ListInstancesVerb,
            RequestId = Guid.NewGuid(),
        }, CancellationToken.None);

        Assert.Equal(RouterResponseKind.Status, response.Kind);
        Assert.Empty(response.Instances!);
    }

    /// <summary>
    /// PBT **P8 摘要含实例**:同一个 RunId 换一个目标实例重发,必须被幂等挡下 ——
    /// 否则"重试"会安静地落到另一个 Rhino 上,而调用方以为那是同一次运行。
    /// </summary>
    [Fact]
    public async Task ReusingARunIdAgainstAnotherInstanceIsRefused()
    {
        (RouterRequestDispatcher dispatcher, _) = Build();
        var runId = Guid.NewGuid();

        RouterRequestFrame first = ExecuteFrame(Guid.NewGuid());
        first.Execute!.Run = Requests.Code(runId, hostInstanceId: Guid.NewGuid());
        await dispatcher.DispatchAsync(first, CancellationToken.None);

        RouterRequestFrame second = ExecuteFrame(Guid.NewGuid());
        second.Execute!.Run = Requests.Code(runId, hostInstanceId: Guid.NewGuid());
        RouterResponseFrame response = await dispatcher.DispatchAsync(second, CancellationToken.None);

        Assert.Equal(SkillErrorCodes.InvalidRequest, response.Code);
    }

    /// <summary>v2 客户端配 v3 router:以专门的码拒绝,而不是含糊的"读不懂"。</summary>
    [Fact]
    public void AV2FrameIsRefusedAsAVersionMismatch()
    {
        Assert.False(RouterControlPipeProtocol.TryParseRequest(
            "{\"v\":2,\"verb\":\"Execute\"}", out _, out string code));
        Assert.Equal(SkillErrorCodes.ProtocolVersionUnsupported, code);

        Assert.False(RouterControlPipeProtocol.TryParseRequest("not json", out _, out string garbage));
        Assert.Equal(ControlPipeProtocol.StatusUnknownRequest, garbage);
    }

    /// <summary>发现在非 Windows 上恒空,不抛 —— 那里本就没有宿主,不必让调用方为平台分岔。</summary>
    [Fact]
    public async Task RealDiscoveryIsEmptyOffWindows()
    {
        if (OperatingSystem.IsWindows()) return;

        IReadOnlyList<HostInstanceDescriptor> instances =
            await new NamedPipeHostDiscovery().ListInstancesAsync(CancellationToken.None);

        Assert.Empty(instances);
    }

    /// <summary>记录第二跳实际用到的端点,用来证伪"落到了别的实例"。</summary>
    sealed class RecordingTransport : IHostTransport
    {
        readonly FakeHostTransport inner = new();

        public List<HostEndpoint> OpenedEndpoints { get; } = new();
        public List<HostEndpoint> CancelledEndpoints { get; } = new();
        public bool CancelAfterOpen { get; set; }

        public async Task<IHostControlSession> BeginSessionAsync(
            HostSessionRequest request, CancellationToken cancellationToken)
        {
            OpenedEndpoints.Add(request.Endpoint);
            IHostControlSession session = await inner.BeginSessionAsync(request, cancellationToken);
            if (CancelAfterOpen)
            {
                await CancelRunAsync(request.Endpoint, request.RunId, cancellationToken);
            }
            return session;
        }

        public Task<CancelRunOutcome> CancelRunAsync(
            HostEndpoint endpoint, Guid runId, CancellationToken cancellationToken)
        {
            CancelledEndpoints.Add(endpoint);
            return inner.CancelRunAsync(endpoint, runId, cancellationToken);
        }

        public Task<HostReachability> ProbeAsync(HostEndpoint endpoint, CancellationToken cancellationToken) =>
            inner.ProbeAsync(endpoint, cancellationToken);
    }
}
