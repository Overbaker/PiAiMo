// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Router;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Router.Core;
using AiMo.Router.Core.Abstractions;
using AiMo.Router.Tests.Support;
using Newtonsoft.Json.Linq;
using AiMo.TestSupport;

namespace AiMo.Router.Tests;

/// <summary>
/// 离线归档 lane 在 router 进程内执行(块 2/3)。
///
/// 这一组的核心不是「结果对不对」——那由 <c>AiMo.GhArchive.Tests</c> 的 92 条守着；
/// 这里守的是**它真的没碰宿主**：传输被换成一个任何成员被调用即抛的实现，
/// 于是「不小心又走回第二跳」不再是一段需要人去读的推理，而是一条会红的测试。
/// </summary>
public class RouterLocalOperationLaneTests
{
    static readonly string SampleDirectory = RepoLayout.RootPath("TestData", "gh-samples");

    const string SampleFileName = "sample-渐变_区间映射-v2.gh";

    static JObject File_(string name) => new() { ["FilePath"] = Path.Combine(SampleDirectory, name) };

    static JObject Folder() => new() { ["FolderPath"] = SampleDirectory };

    /// <summary>任何一个成员被碰到就是缺陷:这条 lane 的全部意义就是不需要宿主。</summary>
    sealed class ThrowingHostTransport : IHostTransport
    {
        public Task<IHostControlSession> BeginSessionAsync(HostSessionRequest request, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("The local lane must never open a host session.");

        public Task<CancelRunOutcome> CancelRunAsync(HostEndpoint endpoint, Guid runId, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("The local lane must never reach a host.");

        public Task<HostReachability> ProbeAsync(HostEndpoint endpoint, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("The local lane must never probe a host.");
    }

    static RouterExecutionService Build() => Listening(new RouterLocalOperationLane());

    /// <summary>router 不监听就不受理 —— 真实路径上这一步在 <c>RouterHost.StartCore</c> 里。</summary>
    static RouterExecutionService Listening(ILocalOperationLane lane)
    {
        var router = new RouterExecutionService(
            new ThrowingHostTransport(), new FakeScriptCompiler(), localLane: lane);
        router.Lifecycle.TryBeginListening();
        return router;
    }

    [Fact]
    public async Task AnOfflineReadSucceedsWithNoHostInSight()
    {
        using RouterExecutionService router = Build();

        ExecutionReport report = await router.ExecuteAsync(
            Requests.Offline("gh_read_gh_file", File_(SampleFileName)), CancellationToken.None);

        Assert.True(report.Success, report.ErrorCode + " " + report.ErrorDetail);
        Assert.NotNull(report.Payload);
    }

    [Fact]
    public async Task AnOfflineFolderScanSucceedsWithNoHostInSight()
    {
        using RouterExecutionService router = Build();

        ExecutionReport report = await router.ExecuteAsync(
            Requests.Offline("gh_scan_gh_folder", Folder()), CancellationToken.None);

        Assert.True(report.Success, report.ErrorCode + " " + report.ErrorDetail);
    }

    /// <summary>
    /// P4：无会话就不铸造目标。空 handle 在本仓的既定含义是「拿它去 resume 会被拒」，
    /// 正是这条 lane 要传达的结论。
    /// </summary>
    [Fact]
    public async Task ALocalReportCarriesNoTargetAtAll()
    {
        using RouterExecutionService router = Build();

        ExecutionReport report = await router.ExecuteAsync(
            Requests.Offline("gh_scan_gh_folder", Folder()), CancellationToken.None);

        Assert.Equal("", report.TargetHandle);
        Assert.Null(report.TargetInfo);
    }

    /// <summary>
    /// D-4：无目标地址空间归 router。拼错名字得到的是确切的 <c>OperationNotFound</c>，
    /// 而不是 <c>HostInstanceNotFound</c> —— 后者会把调用方推向「是不是宿主没开」的错误方向。
    /// </summary>
    [Fact]
    public async Task AnUnknownTargetlessNameIsNotFoundRatherThanUnaddressed()
    {
        using RouterExecutionService router = Build();

        ExecutionReport report = await router.ExecuteAsync(
            Requests.UnregisteredOffline(), CancellationToken.None);

        Assert.False(report.Success);
        Assert.Equal(SkillErrorCodes.OperationNotFound, report.ErrorCode);
    }

    [Fact]
    public async Task AWrongVersionOfALocalOperationIsUnsupportedRatherThanMissing()
    {
        using RouterExecutionService router = Build();
        SkillRunRequest request = Requests.Offline("gh_read_gh_file", File_(SampleFileName));
        // 从活体目录派生一个必定未注册的版本:写死 "2.0.0" 的话,
        // 哪天算子真升到 2.0.0,这条测试会静默变成「断言一件已成立的事」。
        request.OperationVersion = Requests.OperationVersion + ".never-registered";

        ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

        Assert.False(report.Success);
        Assert.Equal(SkillErrorCodes.OperationVersionUnsupported, report.ErrorCode);
    }

    [Theory]
    [InlineData("relative/path.gh")]
    [InlineData("/absolute/but/absent.gh")]
    public async Task ABadPathIsRejectedBeforeAnythingIsOpened(string path)
    {
        using RouterExecutionService router = Build();

        ExecutionReport report = await router.ExecuteAsync(
            Requests.Offline("gh_read_gh_file", new JObject { ["FilePath"] = path }), CancellationToken.None);

        Assert.False(report.Success);
        Assert.Equal(SkillErrorCodes.InvalidOperationParameters, report.ErrorCode);
    }

    /// <summary>
    /// P3：已知本地操作带上宿主 id 仍然走本地,结果与不带时一致。
    /// 既有参考客户端总会送一个宿主 id;要求它缺省等于把这条 lane 对现有客户端关死。
    /// 传输是会抛的那个,所以「成功」本身就证明了它没被送去宿主。
    /// </summary>
    [Fact]
    public async Task ASuppliedHostInstanceIdIsIgnoredForAKnownLocalOperation()
    {
        using RouterExecutionService router = Build();

        ExecutionReport without = await router.ExecuteAsync(
            Requests.Offline("gh_scan_gh_folder", Folder()), CancellationToken.None);

        SkillRunRequest addressed = Requests.Offline("gh_scan_gh_folder", Folder());
        addressed.HostInstanceId = Requests.HostInstance;
        ExecutionReport with = await router.ExecuteAsync(addressed, CancellationToken.None);

        Assert.True(with.Success, with.ErrorCode + " " + with.ErrorDetail);
        Assert.Equal(without.Success, with.Success);
        Assert.Equal("", with.TargetHandle);
        Assert.Null(with.TargetInfo);
    }

    /// <summary>
    /// scope 写错的**已知**操作要拿到确切的 <c>OperationTargetMismatch</c>。
    /// 送去宿主换回的会是 <c>OperationNotFound</c> —— 那句话是假的：操作存在，错的是层级。
    /// 参数必须合法:目录先绑参数、后比 scope,参数不合法时先撞上的是 InvalidOperationParameters。
    /// </summary>
    [Fact]
    public async Task AKnownLocalOperationAtTheWrongScopeIsAMismatchRatherThanMissing()
    {
        using RouterExecutionService router = Build();
        SkillRunRequest request = Requests.Offline("gh_read_gh_file", File_(SampleFileName));
        request.Scope = TargetScope.RhinoDocument;

        ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

        Assert.False(report.Success);
        Assert.Equal(SkillErrorCodes.OperationTargetMismatch, report.ErrorCode);
    }

    /// <summary>
    /// 反面：**未知**名字带着宿主 id 仍归宿主 —— 日后插件新增 Host 层级算子不会被 router 截胡。
    /// 走宿主路径就会碰到那个会抛的传输，于是报告是一份失败而非 <c>OperationNotFound</c>。
    /// </summary>
    [Fact]
    public async Task AnUnknownNameWithAHostInstanceIdStillGoesToTheHost()
    {
        using RouterExecutionService router = Build();

        ExecutionReport report = await router.ExecuteAsync(
            Requests.UnregisteredAddressed(), CancellationToken.None);

        Assert.False(report.Success);
        Assert.NotEqual(SkillErrorCodes.OperationNotFound, report.ErrorCode);
    }

    /// <summary>
    /// 实现期发现的一条约束：`hostInstanceId` 为空 **加** `targetRef` 有值，
    /// 恰恰是既有客户端的 resume 规范形态(句柄的 `h=` 段带着实例身份)。
    /// 本地 lane 若忽略 `targetRef`，就会劫持所有 Host 层级的 resume。
    /// </summary>
    [Fact]
    public void ARequestCarryingATargetHandleIsNeverLocal()
    {
        SkillRunRequest request = Requests.Offline("gh_read_gh_file");
        request.TargetRef = "aimo:gh/h=aff41872/d=faf2056d/t=-/s=7500a277";

        Assert.False(new RouterLocalOperationLane().Handles(request));
    }

    [Fact]
    public void ACodeRequestIsNeverLocalEvenAtHostScope()
    {
        SkillRunRequest request = Requests.Offline("gh_read_gh_file");
        request.Kind = ExecutionKind.CSharpCode;

        Assert.False(LocalOperationPolicy.IsTargetless(request));
    }

    /// <summary>3.6：发现与分派取自同一份目录。两份清单必然漂移,而漂移不可见。</summary>
    [Fact]
    public async Task DiscoveryProjectsTheSameCatalogThatDispatchUses()
    {
        var lane = new RouterLocalOperationLane();
        CapabilityCatalog described = lane.Describe();

        Assert.NotEmpty(described.Operations);
        Assert.NotEqual("", described.CatalogHash);

        using RouterExecutionService router = Listening(lane);

        foreach (OperationDescriptor descriptor in described.Operations)
        {
            ExecutionReport report = await router.ExecuteAsync(
                Requests.OfflineFor(descriptor), CancellationToken.None);

            // 参数是空的,所以每一条都会失败 —— 但**不能**以「这条操作不存在」失败。
            Assert.NotEqual(SkillErrorCodes.OperationNotFound, report.ErrorCode);
            Assert.NotEqual(SkillErrorCodes.OperationVersionUnsupported, report.ErrorCode);
        }
    }

    /// <summary>
    /// 3.10：本地 lane 的边界。只读且 Host 层级 —— 任何需要活体文档、undo 或世代的操作
    /// 都不属于这里，而离线适配器对那些原语是**抛**的，越界会在运行期炸而不是静默给出假报告。
    /// </summary>
    [Fact]
    public void EveryLocalOperationIsReadOnlyAndHostScoped()
    {
        CapabilityCatalog described = new RouterLocalOperationLane().Describe();

        Assert.All(described.Operations, descriptor =>
        {
            Assert.Equal(TargetScope.Host, descriptor.Scope);
            Assert.True(
                descriptor.Mutability == OperationMutability.ReadOnly,
                $"{descriptor.Key} mutates; it does not belong in the router-local lane.");
        });
    }

    /// <summary>4.6 / HC2：`describe_capabilities` 已在 Rhino 侧注册,不得在这里再注册一条同名的。</summary>
    [Fact]
    public void TheLocalCatalogDoesNotRedeclareTheHostSideDiscoveryOperation()
    {
        CapabilityCatalog described = new RouterLocalOperationLane().Describe();

        Assert.DoesNotContain(described.Operations, d => d.Name == "describe_capabilities");
    }

    /// <summary>
    /// **经真实第一跳入口**验证可达性。
    ///
    /// 这条是被评审逼出来的：上面所有测试都直接调 <see cref="RouterExecutionService"/>，
    /// 而生产路径要先过 <c>RouterRequestDispatcher</c> —— 它曾在任何分类之前就以
    /// <c>HostInstanceNotFound</c> 拒掉每一个无寻址请求。少了这一条，
    /// 那 16 条绿灯证明的只是「如果请求能进来它会正确执行」，
    /// 而**请求根本进不来** —— 与这个 change 起因的那个缺陷是同一类。
    /// </summary>
    [Fact]
    public async Task ATargetlessOperationIsReachableThroughTheRealDispatcher()
    {
        using RouterExecutionService router = Build();
        var dispatcher = new Dispatch.RouterRequestDispatcher(router, new FakeHostDiscovery());

        RouterResponseFrame response = await dispatcher.DispatchAsync(new RouterRequestFrame
        {
            V = RouterControlPipeProtocol.Version,
            Verb = RouterControlPipeProtocol.ExecuteVerb,
            RequestId = Guid.NewGuid(),
            Execute = new RouterExecuteRequest
            {
                Run = Requests.Offline("gh_scan_gh_folder", Folder()),
            },
        }, CancellationToken.None);

        Assert.Equal(RouterResponseKind.Result, response.Kind);
        Assert.True(response.Execution!.Success, response.Execution.ErrorCode + " " + response.Execution.ErrorDetail);
    }

    /// <summary>
    /// 反面：缺寻址的**非**本地请求仍被拒，稳定码不变 —— 下移的是包装，不是规则。
    /// </summary>
    [Fact]
    public async Task ANonLocalRequestWithoutAddressingIsStillRefusedWithTheSameCode()
    {
        using RouterExecutionService router = Build();
        var dispatcher = new Dispatch.RouterRequestDispatcher(router, new FakeHostDiscovery());

        RouterResponseFrame response = await dispatcher.DispatchAsync(new RouterRequestFrame
        {
            V = RouterControlPipeProtocol.Version,
            Verb = RouterControlPipeProtocol.ExecuteVerb,
            RequestId = Guid.NewGuid(),
            Execute = new RouterExecuteRequest { Run = Requests.Code(hostInstanceId: Guid.Empty) },
        }, CancellationToken.None);

        Assert.False(response.Execution!.Success);
        Assert.Equal(SkillErrorCodes.HostInstanceNotFound, response.Execution.ErrorCode);
    }

    /// <summary>
    /// 4.1/4.7：发现面经真实第一跳可用，且**零实例时照样可用** ——
    /// 这正是它存在的场景：agent 面前什么都没开，它需要知道自己还能做什么。
    /// </summary>
    [Fact]
    public async Task DescribeCapabilitiesAnswersFromTheRealDispatcherWithNoInstances()
    {
        using RouterExecutionService router = Build();
        var discovery = new FakeHostDiscovery();
        var dispatcher = new Dispatch.RouterRequestDispatcher(router, discovery);

        RouterResponseFrame capabilities = await dispatcher.DispatchAsync(
            Frame(RouterControlPipeProtocol.DescribeCapabilitiesVerb), CancellationToken.None);
        RouterResponseFrame instances = await dispatcher.DispatchAsync(
            Frame(RouterControlPipeProtocol.ListInstancesVerb), CancellationToken.None);

        Assert.Equal(RouterResponseKind.Status, capabilities.Kind);
        Assert.NotEmpty(capabilities.Capabilities!.Operations);
        Assert.NotEqual("", capabilities.Capabilities.CatalogHash);
        // 同时空着的实例集证明这条发现面确实不依赖任何宿主。
        Assert.Empty(instances.Instances!);
    }

    /// <summary>
    /// 4.2：无截止时间的动词落到预算上界。写死成一个小值会让发现在慢机器上偶发超时，
    /// 而那种失败看起来像「router 挂了」。
    /// </summary>
    [Fact]
    public void DescribeCapabilitiesHasNoDeadlineAndFallsToTheUpperBound()
    {
        Assert.Equal(
            RouterControlPipeProtocol.MaxDeadlineHorizon,
            RouterControlPipeProtocol.BudgetFor(
                Frame(RouterControlPipeProtocol.DescribeCapabilitiesVerb), () => DateTimeOffset.UtcNow));
    }

    /// <summary>P2：同一份目录两次投影逐字相同 —— 发现不能带随机性,否则调用方无法判缓存是否过期。</summary>
    [Fact]
    public void DiscoveryIsDeterministic()
    {
        var lane = new RouterLocalOperationLane();

        CapabilityCatalog first = lane.Describe();
        CapabilityCatalog second = lane.Describe();

        Assert.Equal(first.CatalogHash, second.CatalogHash);
        Assert.Equal(
            first.Operations.Select(d => d.Key),
            second.Operations.Select(d => d.Key));
    }

    /// <summary>
    /// 缺寻址的**非**本地请求必须在解析与受理**之前**就被拒。
    ///
    /// 排在后面的代价有两层，第二层更隐蔽：一个没写宿主的代码请求会先拿到 `CompileFailed`
    /// （真正的毛病却是"没说发给谁"），而且它会**占掉一个 RunId 的受理记录** ——
    /// 于是调用方补上宿主 id、用同一个 RunId 重试时撞上 digest 不匹配，
    /// 一个本可自愈的错误变成了死路。这条测试钉的就是「重试能成」。
    /// </summary>
    [Fact]
    public async Task AnUnaddressedRequestIsRefusedWithoutConsumingItsRunId()
    {
        using RouterExecutionService router = Build();
        var runId = Guid.NewGuid();

        ExecutionReport refused = await router.ExecuteAsync(
            Requests.Code(runId, hostInstanceId: Guid.Empty), CancellationToken.None);

        Assert.False(refused.Success);
        Assert.Equal(SkillErrorCodes.HostInstanceNotFound, refused.ErrorCode);
        // 没有被受理,所以查不到这次运行 —— 这正是 RunId 仍然可用的证据。
        Assert.Null(router.GetRun(runId));

        // 同一个 RunId 补上宿主 id 重试:它必须真的走出去(碰到那个会抛的传输),
        // 而不是被 digest 不匹配挡回来。
        ExecutionReport retried = await router.ExecuteAsync(
            Requests.Code(runId, hostInstanceId: Requests.HostInstance), CancellationToken.None);

        Assert.NotEqual(SkillErrorCodes.InvalidRequest, retried.ErrorCode);
    }

    static RouterRequestFrame Frame(string verb) => new()
    {
        V = RouterControlPipeProtocol.Version,
        Verb = verb,
        RequestId = Guid.NewGuid(),
    };

    /// <summary>2.6：本地 run 与其他 lane 一样在册,断连后可按 RunId 取回。</summary>
    [Fact]
    public async Task ALocalRunIsRetrievableByRunId()
    {
        using RouterExecutionService router = Build();
        SkillRunRequest request = Requests.Offline("gh_scan_gh_folder", Folder());

        await router.ExecuteAsync(request, CancellationToken.None);

        Assert.NotNull(router.GetRun(request.RunId));
    }
}
