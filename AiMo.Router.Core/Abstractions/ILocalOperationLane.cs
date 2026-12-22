// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;

namespace AiMo.Router.Core.Abstractions
{
    /// <summary>
    /// **Router 自己受理**的那一族操作：不取目标、不持租约、不碰 Rhino 与 GH，
    /// 唯一的外部状态是文件系统。今天只有离线归档读取属于这一族。
    ///
    /// 为什么要有它：这些操作先前只能经第二跳送进插件，于是「读一份 `.gh` 文件」被绑在
    /// 「有一个活着且不忙的 Rhino」上 —— 而那个前提与操作本身毫无关系。
    ///
    /// **核心只认这个抽象**：具体实现连同 <c>AiMo.GhArchive</c> 依赖都留在 <c>AiMo.Router</c>，
    /// 于是 <c>AiMo.Router.Core</c> 仍然只依赖契约与抽象(工程边界见 AiMo.Router.Core.csproj)。
    /// </summary>
    public interface ILocalOperationLane
    {
        /// <summary>
        /// 这条请求是否由本地受理。判据是**两者取或**，各自解决一个问题：
        ///
        /// ① **名字在本地目录里** —— 无论调用方带没带 <c>hostInstanceId</c>。
        ///    既有参考客户端总会送一个宿主 id，若把「必须没有宿主 id」当作硬条件，
        ///    那些客户端**永远够不到**这条 lane，而向后兼容正是它存在的前提之一。
        ///
        /// ② **完全没有寻址的 <c>Host</c> 层级请求**（见 <see cref="LocalOperationPolicy.IsTargetless"/>）——
        ///    名字拼错时应当得到 <c>OperationNotFound</c>，而不是走一趟宿主路径再换回一句
        ///    <c>HostInstanceNotFound</c>：后者会把「名字拼错」误导成「没有宿主」。
        ///
        /// 两者都要求 <c>TargetRef</c> 为空，理由见 <see cref="LocalOperationPolicy.IsTargetless"/>。
        /// 带宿主 id 的**未知**名字因此仍然走宿主 —— 日后插件新增 <c>Host</c> 层级算子不会被 router 截胡。
        /// </summary>
        bool Handles(SkillRunRequest request);

        /// <summary>在 router 进程内执行，产出恰好一份终态报告。不建任何宿主会话。</summary>
        Task<ExecutionReport> ExecuteAsync(SkillRunRequest request, CancellationToken cancellationToken);

        /// <summary>
        /// 本地目录的实时投影。<see cref="CapabilityRegistry"/> 是**进程内**静态汇总点，
        /// 跨进程聚合在当前架构下做不到 —— 所以本地能力必须有自己的发现面，
        /// 而不是指望插件的 <c>describe_capabilities</c> 替它说话。
        /// </summary>
        CapabilityCatalog Describe();
    }

    /// <summary>
    /// 不受理任何请求的本地 lane。<see cref="RouterExecutionService"/> 的默认值取它，
    /// 于是既有构造调用与既有测试**一行不改**，行为也逐字不变。
    /// </summary>
    public sealed class NoLocalOperationLane : ILocalOperationLane
    {
        public static readonly NoLocalOperationLane Instance = new();

        NoLocalOperationLane() { }

        public bool Handles(SkillRunRequest request) => false;

        public Task<ExecutionReport> ExecuteAsync(SkillRunRequest request, CancellationToken cancellationToken) =>
            throw new NotSupportedException("This router has no local operation lane; Handles() never claims a request.");

        public CapabilityCatalog Describe() => new();
    }

    /// <summary>
    /// 无目标请求的判据。**只有一处** —— 分派与守卫共用它，不允许两边各写一份再慢慢漂开。
    /// </summary>
    public static class LocalOperationPolicy
    {
        /// <summary>
        /// 四条同时成立才算无目标请求：operation lane、<c>Host</c> 层级、无宿主 id、无句柄。
        ///
        /// <c>TargetRef</c> 必须为空,而且这一条**不是**多余的:
        /// 「<c>hostInstanceId</c> 为空 + <c>targetRef</c> 有值」恰恰是既有客户端 resume 的规范形态 ——
        /// 实例身份藏在句柄的 <c>h=</c> 段里。忽略 <c>targetRef</c> 就会让本地 lane
        /// 劫持每一次 <c>Host</c> 层级的 resume,而那些请求指向的是真实存在的宿主会话。
        /// </summary>
        public static bool IsTargetless(SkillRunRequest request) =>
            request.Kind == ExecutionKind.Operation
            && request.Scope == TargetScope.Host
            && request.HostInstanceId == Guid.Empty
            && CarriesNoHandle(request);

        /// <summary>句柄一律排除,两条判据共用。</summary>
        public static bool CarriesNoHandle(SkillRunRequest request) =>
            string.IsNullOrEmpty(request.TargetRef);
    }
}
