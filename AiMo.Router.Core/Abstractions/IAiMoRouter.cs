// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Router.Core.Composer;
using AiMo.Router.Core.Sequence;
using AiMo.Router.Core.Runs;

namespace AiMo.Router.Core.Abstractions
{
    /// <summary>一次取消的结果。**受理不等于已停止** —— 进行中的宿主调用不可抢占。</summary>
    public enum CancelRunOutcome
    {
        /// <summary>已受理。</summary>
        Accepted = 0,

        /// <summary>没有这个 RunId(从未存在,或终态保留期已过)。</summary>
        NotFound = 1,

        /// <summary>该 run 已是终态,取消无事可做。</summary>
        AlreadyTerminal = 2,
    }

    /// <summary>
    /// Router 的全部对外能力。**与传输无关** —— 第一跳适配器(命名管道,将来可能是别的)
    /// 只负责把线上帧翻译成这几个调用,不参与任何编排决策。
    /// </summary>
    public interface IAiMoRouter
    {
        /// <summary>
        /// 执行一次 skill run,等唯一终态报告。
        /// <paramref name="routerStopping"/> 是 router 关停信号 —— **不是客户端断连信号**:
        /// 关掉一条客户端管道不取消已受理的 run,否则一次网络抖动就会毁掉一次几十秒的建模。
        /// </summary>
        Task<ExecutionReport> ExecuteAsync(SkillRunRequest request, CancellationToken routerStopping);

        Task<ComposerResult> ComposeAsync(ComposerCommand command, CancellationToken routerStopping);

        /// <summary>
        /// 一次调用跑一串步骤,返回**一份**聚合结果。步骤可混排 <c>Operation</c> 与两条代码 lane;
        /// 整个序列共用一把目标锁,中途漂移即整条以 <c>TargetChanged</c> 失败。
        /// </summary>
        Task<SequenceResult> SequenceAsync(SequenceCommand command, CancellationToken routerStopping);

        /// <summary>断线重连后取回状态或终态。找不到返回 null —— 那与"还在跑"是两件事。</summary>
        RouterRunModel? GetRun(Guid runId);

        CancelRunOutcome CancelRun(Guid runId);

        RouterHealth GetStatus();

        /// <summary>
        /// Router **本地**目录的实时投影。空目录是合法答案 —— 没有本地算子不是错误。
        ///
        /// 它不含插件侧算子,也不试图跨进程聚合:<c>CapabilityRegistry</c> 是进程内静态的,
        /// 聚合在当前架构下做不到,而一个撒谎的聚合面比两个诚实的面坏得多。
        /// </summary>
        CapabilityCatalog DescribeCapabilities();

        /// <summary>
        /// One host lane's catalog over the host control plane (host-integration 12.1). Unlike the Rhino-registered
        /// <c>describe_capabilities</c> operation it needs no document target, so the Grasshopper lane can be described
        /// on its own. It never aggregates across processes.
        /// </summary>
        Task<LaneDescription> DescribeLaneAsync(Guid hostInstanceId, string lane, CancellationToken cancellationToken);
    }
}
