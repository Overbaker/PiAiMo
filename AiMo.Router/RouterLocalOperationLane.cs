// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using AiMo.GhArchive;
using AiMo.Router.Core.Abstractions;

namespace AiMo.Router
{
    /// <summary>
    /// Router 进程内的离线归档 lane。
    ///
    /// **为什么在 router 而不是插件里**：这两条操作唯一的外部状态是文件系统。放进插件，
    /// 它们就被绑在「有一个活着且不忙的 Rhino」上 —— 而那个前提与读一份 `.gh` 文件毫无关系。
    /// 放在 router，Rhino 没开、GH 卡在解算中都不影响它。
    ///
    /// **目录只有一份**：分派与发现取的是同一个 <see cref="OperationCatalog{TContext}"/> 实例。
    /// 两份清单必然漂移，而漂移不可见 —— 那正是 `describe_capabilities` 从一开始就反射活体注册的理由。
    ///
    /// **不登记进 <see cref="CapabilityRegistry"/>**：那是插件进程内的汇总点，供 Rhino 侧的
    /// `describe_capabilities` 反射。router 是另一个进程，登记进去没有任何读者，
    /// 只会让人误以为两边已经打通。本地能力走第一跳的 <c>DescribeCapabilities</c> 动词。
    /// </summary>
    public sealed class RouterLocalOperationLane : ILocalOperationLane
    {
        readonly OperationCatalog<GhArchiveOperationContext> catalog;
        readonly OperationHost<GhArchiveOperationContext> host;
        readonly HashSet<string> localNames;

        public RouterLocalOperationLane()
        {
            catalog = new OperationCatalog<GhArchiveOperationContext>();
            new GhArchiveOperations().RegisterInto(catalog);
            host = new OperationHost<GhArchiveOperationContext>(catalog, new GhArchiveOperationHostAdapter());
            // 目录在构造之后不再变动,名字集因而可以快照。**只快照名字,不快照版本** ——
            // 版本错的请求要落进本地目录才能拿到 OperationVersionUnsupported,
            // 送去宿主只会换回一句「没有这条操作」,把「版本写错了」说成「东西不存在」。
            localNames = catalog.Describe().Operations
                .Select(descriptor => descriptor.Name)
                .ToHashSet(StringComparer.Ordinal);
        }

        public bool Handles(SkillRunRequest request) =>
            LocalOperationPolicy.CarriesNoHandle(request)
            && (IsLocalName(request) || LocalOperationPolicy.IsTargetless(request));

        /// <summary>
        /// 名字在本地目录里就归本地,**不看 scope 也不看宿主 id**。
        ///
        /// 不看宿主 id：既有客户端总会送一个，要求它缺省等于把这条 lane 对它们关死。
        /// 不看 scope：scope 写错的请求要落进本地目录才能拿到确切的
        /// <c>OperationTargetMismatch</c>；送去宿主换回的是 <c>OperationNotFound</c>，
        /// 那句话是假的 —— 这条操作确实存在，只是层级写错了。
        /// </summary>
        bool IsLocalName(SkillRunRequest request) =>
            request.Kind == ExecutionKind.Operation && localNames.Contains(request.OperationName);

        public CapabilityCatalog Describe() => catalog.Describe();

        public async Task<ExecutionReport> ExecuteAsync(
            SkillRunRequest request, CancellationToken cancellationToken)
        {
            // GH_IO 的反序列化是同步的,交给线程池 —— 否则一次大目录扫描会占住 router 的异步流水线。
            ExecutionReport report = await Task
                .Run(() => host.Execute(BuildRequest(request), cancellationToken), cancellationToken)
                .ConfigureAwait(false);

            report.ConversationId = request.ConversationId;
            report.WindowShown = false;
            // **不铸造目标**。OperationHost 会按惯例填一份只带世代的 TargetInfo,
            // 但这条 lane 根本没有目标,世代 0 是个凭空的值;留着它等于宣称存在一个可比对的目标。
            // TargetHandle 同理保持空串 —— 空串在本仓的既定含义就是「会话没建成」,
            // 而这里是「压根不需要会话」,两者对调用方的结论一致:不要拿它去 resume。
            report.TargetInfo = null;
            return report;
        }

        static ExecutionRequest BuildRequest(SkillRunRequest request) =>
            new()
            {
                RunId = request.RunId,
                ConversationId = request.ConversationId,
                Kind = ExecutionKind.Operation,
                // **原样透传,不许写死成 Host**。写死会把「scope 写错」悄悄改对,
                // 于是调用方永远学不到自己发错了 —— 而目录里那条 OperationTargetMismatch
                // 正是为这种情况准备的。本地目录里全是 Host 层级算子,不匹配就该判死。
                Scope = request.Scope,
                OperationName = request.OperationName,
                OperationVersion = request.OperationVersion,
                Parameters = request.Parameters,
                DeadlineUtc = request.DeadlineUtc,
                LangInCN = request.LangInCN,
                GroundingMode = request.GroundingMode,
            };
    }
}
