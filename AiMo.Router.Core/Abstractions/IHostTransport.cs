// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Collections.Immutable;
using AiMo.Common.Execution;
using AiMo.Common.Router;
using AiMo.Common.Session;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;

namespace AiMo.Router.Core.Abstractions
{
    /// <summary>宿主可达性。会话断开之后**唯一能真正观察到**的三种情况,故障翻译据此分岔。</summary>
    public enum HostReachability
    {
        /// <summary>宿主的控制端点不存在 —— 进程没在监听(从未启动,或运行中消失)。</summary>
        Absent = 0,

        /// <summary>端点在,但连接或应答超时 —— 进程还活着,已经不响应了。</summary>
        Unresponsive = 1,

        /// <summary>连上并拿到应答 —— 宿主健在。</summary>
        Responsive = 2,
    }

    /// <summary>开一条宿主会话所需的全部信息。目标解析由宿主完成,这里只带选择条件。</summary>
    public sealed record HostSessionRequest(
        HostEndpoint Endpoint,
        Guid TargetInstanceId,
        Guid TargetDocumentId,
        string TargetDocumentName,
        Guid TargetRhinoDocumentId,
        Guid RunId,
        string AgentId,
        string ConversationId,
        TargetScope Scope,
        TargetHandle? TargetHandle);

    /// <summary>
    /// 宿主握手结果:编译要用的运行期版本与程序集路径 + 会话已解析的目标。
    /// 三者都来自真正在跑的宿主进程,router 不猜、不编造。
    /// </summary>
    public sealed record HostDescriptor(
        string Version,
        ImmutableArray<string> AssemblyPaths,
        SkillRunTargetInfo? Target,
        ImmutableArray<string> CoreAssemblyPaths = default,
        AiMo.Common.Execution.HostRuntimeFlavor Runtime =
            AiMo.Common.Execution.HostRuntimeFlavor.Unknown)
    {
        /// <summary>
        /// 宿主那一代的核心 BCL。空 = 宿主没报(旧版宿主) —— 由编译方按 <see cref="Runtime"/> 决定
        /// 回落(同代)还是失败(跨代)。默认值刻意是 <c>default</c> 而非空数组:
        /// 这样现存的三参构造调用点无需改动,而 <see cref="ImmutableArray{T}.IsDefaultOrEmpty"/> 对两者一致。
        /// </summary>
        public ImmutableArray<string> CoreAssemblyPaths { get; init; } = CoreAssemblyPaths;
    }

    /// <summary>
    /// 第二跳的出口抽象。**核心只认这个接口,不认管道** —— 将来换传输只是换一个实现,
    /// 而运行编排、编译、故障翻译、终态闸门全都不动。
    /// </summary>
    /// <summary>
    /// 实例发现。枚举 <c>\\.\pipe\</c> 下匹配实例前缀的端点,再逐个问一次 `Status` 取身份与元数据。
    ///
    /// **不维护注册表、租约或续期状态。** 那套东西宣称解决的 TOCTOU 竞态它自己也解决不了
    /// (租约只是发现证据,精确连接失败才是权威),却要新增一条管道、一套帧和两个插件里的定时器;
    /// 而 Router 是非守护进程,注册表方案每次拉起还有一段发现空窗。
    /// </summary>
    public interface IHostDiscovery
    {
        Task<IReadOnlyList<HostInstanceDescriptor>> ListInstancesAsync(CancellationToken cancellationToken);
    }

    public interface IHostTransport
    {
        /// <summary>
        /// 只建立或恢复控制会话。成功返回即表示会话 id 已真实存在、可以回传给调用方；
        /// 执行管道连接刻意留给第二阶段，避免连接失败把这个已经成立的事实吞掉。
        /// </summary>
        Task<IHostControlSession> BeginSessionAsync(HostSessionRequest request, CancellationToken cancellationToken);

        /// <summary>
        /// 向宿主发一次取消。**必须能在一条全新连接上发出** ——
        /// 正在执行的那条会话此刻正被占着读终态帧,借它发取消只会排在终态后面,永远来不及。
        /// </summary>
        Task<CancelRunOutcome> CancelRunAsync(HostEndpoint endpoint, Guid runId, CancellationToken cancellationToken);

        /// <summary>探一次宿主是否还在。会话断开后据此区分「进程没了」「不应答」「健在」。</summary>
        Task<HostReachability> ProbeAsync(HostEndpoint endpoint, CancellationToken cancellationToken);

        /// <summary>
        /// Control-plane capability schema of one lane (host-integration 12.1). No session, no target. Transports that
        /// cannot ask answer <see cref="SkillErrorCodes.HostVersionUnsupported"/>, the same code an older host earns.
        /// </summary>
        Task<LaneDescription> DescribeLaneAsync(HostEndpoint endpoint, string lane, CancellationToken cancellationToken) =>
            Task.FromResult(LaneDescription.Failed(SkillErrorCodes.HostVersionUnsupported, "This transport cannot describe lanes."));
    }

    /// <summary>A lane's catalog, or the stable code explaining why there is none.</summary>
    public sealed record LaneDescription(AiMo.Common.Operations.CapabilityCatalog? Catalog, string Code, string Detail)
    {
        public static LaneDescription Of(AiMo.Common.Operations.CapabilityCatalog catalog) => new(catalog, "", "");

        public static LaneDescription Failed(string code, string detail) => new(null, code, detail);
    }

    /// <summary>已经建立或恢复、但尚未要求执行管道连接的控制会话。</summary>
    public interface IHostControlSession
    {
        ControlSessionId ControlSessionId { get; }

        SkillRunTargetInfo? ResolvedTarget { get; }

        Task<IHostExecutionSession> ConnectExecutionAsync(CancellationToken cancellationToken);
    }

    /// <summary>一条已建立的宿主执行会话。</summary>
    public interface IHostExecutionSession : IAsyncDisposable
    {
        /// <summary>宿主为本次控制会话铸造（或恢复）的 typed 身份，用于构造可回传的 target handle。</summary>
        ControlSessionId ControlSessionId { get; }

        /// <summary>建会话时宿主解析出的目标。握手会给出更新的一份,以握手为准。</summary>
        SkillRunTargetInfo? ResolvedTarget { get; }

        Task<HostDescriptor> HandshakeAsync(CancellationToken cancellationToken);

        /// <summary>执行并等待终态报告。Print 在到达时立即回调,不缓冲到最后。</summary>
        Task<ExecutionReport> ExecuteAsync(
            ExecutionRequest request, Action<string> onPrint, CancellationToken cancellationToken);
    }
}
