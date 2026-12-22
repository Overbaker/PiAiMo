// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Router
{
    /// <summary>响应种类。<c>Result</c> 带终态载荷,<c>Status</c> 带有界计数,<c>Error</c> 带稳定码。</summary>
    public static class RouterResponseKind
    {
        public const string Result = "Result";
        public const string Status = "Status";
        public const string Error = "Error";
    }

    /// <summary>
    /// 第一跳请求帧。<see cref="V"/> 无默认值:缺失(反序列化得 0)即非 v2,由解析器拒绝。
    ///
    /// <see cref="RequestId"/> 与 <see cref="RunId"/> 是两件事:前者关联**这一次连接上的请求与应答**,
    /// 断连即失去意义;后者标识**那次运行**,跨断连存活。合成一个字段的协议无法表达
    /// 「断线重连后再问一次同一次运行」——而那正是常驻 router 存在的理由之一。
    /// </summary>
    public sealed class RouterRequestFrame
    {
        public int V { get; set; }

        public string Verb { get; set; } = "";

        public Guid RequestId { get; set; }

        /// <summary>GetRun / CancelRun 的目标运行。Execute / Compose 的 RunId 在各自的载荷里。</summary>
        public Guid RunId { get; set; }

        public RouterExecuteRequest? Execute { get; set; }

        public RouterComposeRequest? Compose { get; set; }

        public RouterSequenceRequest? Sequence { get; set; }

        /// <summary>
        /// <c>DescribeLane</c> payload (host-integration 12.1). Omitted (not null) when absent, so frames built by this
        /// assembly stay readable by Routers that predate the verb.
        /// </summary>
        [Newtonsoft.Json.JsonProperty(NullValueHandling = Newtonsoft.Json.NullValueHandling.Ignore)]
        public RouterDescribeLaneRequest? DescribeLane { get; set; }
    }

    /// <summary>One host lane's catalog, asked of one named instance (host-integration 12.1).</summary>
    public sealed class RouterDescribeLaneRequest
    {
        public Guid HostInstanceId { get; set; }

        /// <summary><c>AiMo.Rhino</c> or <c>AiMo.Grasshopper</c> (<see cref="HostLaneNames"/>).</summary>
        public string Lane { get; set; } = "";
    }

    /// <summary>
    /// 提交一次 skill run。载荷直接就是 <see cref="SkillRunRequest"/> ——
    /// 第一跳不另建一套镜像 DTO,那样每加一个字段都要在两处改,而漏改的那一侧会静默丢字段。
    /// </summary>
    public sealed class RouterExecuteRequest
    {
        public SkillRunRequest? Run { get; set; }
    }

    /// <summary>
    /// 提交一次 composer 调用。规格随请求带进来而不是给一个路径 ——
    /// 「router 与客户端共享文件系统」这条假设只在从前的 CLI 形态下成立。
    /// </summary>
    public sealed class RouterComposeRequest
    {
        public Guid RunId { get; set; }

        /// <summary>目标宿主实例。必填 —— 见 <see cref="RouterExecuteRequest"/> 上的说明。</summary>
        public Guid HostInstanceId { get; set; }

        /// <summary>
        /// 稳定的编排者身份。**必填**:composer 的每一步都会建一次会话,
        /// 而 router 在建会话之前就拒绝空 <c>AgentId</c>。execute 那条路径的身份藏在
        /// 它内嵌的 <see cref="SkillRunRequest"/> 里,compose 是扁平帧,必须自己带。
        /// </summary>
        public string AgentId { get; set; } = "";

        /// <summary>对话身份。与 <see cref="AgentId"/> 一同透传给每一步;仅追踪不锁定,不参与任何准入。</summary>
        public string ConversationId { get; set; } = "";

        /// <summary><c>ComponentScaffold</c> 或 <c>ComponentApply</c>。枚举以字符串编码,拒绝整数。</summary>
        public string Action { get; set; } = "";

        public JObject? Spec { get; set; }

        /// <summary>可选落盘路径(**router 侧的路径**)。为空表示只把生成的代码回给调用方。</summary>
        public string OutputPath { get; set; } = "";

        public SkillRunTargetSelector Target { get; set; } = new SkillRunTargetSelector();

        public DateTimeOffset DeadlineUtc { get; set; }

        public bool LangInCN { get; set; } = true;
    }

    /// <summary>
    /// 提交一次序列。身份与 deadline 在序列级声明后逐步透传 —— 与 <see cref="RouterComposeRequest"/>
    /// 同一理由:每一步都自建会话,而 router 在建会话之前就拒绝空 <c>AgentId</c>。
    /// </summary>
    public sealed class RouterSequenceRequest
    {
        public Guid RunId { get; set; }

        /// <summary>目标宿主实例。必填 —— 分步之间换进程,后一步会去改前一步没碰过的文档。</summary>
        public Guid HostInstanceId { get; set; }

        public string AgentId { get; set; } = "";

        /// <summary>对话身份,透传给每一步;仅追踪不锁定,序列的目标锁按 run 持有、与对话无关。</summary>
        public string ConversationId { get; set; } = "";

        /// <summary>
        /// <c>Abort</c> 或 <c>Continue</c>。枚举以字符串编码,拒绝整数。
        /// <c>Rollback</c> 在运行时被显式拒绝并说明理由 —— 不静默降级成别的行为。
        /// </summary>
        public string OnFailure { get; set; } = "";

        public SkillRunTargetSelector Target { get; set; } = new SkillRunTargetSelector();

        public RouterSequenceStep[] Steps { get; set; } = Array.Empty<RouterSequenceStep>();

        public DateTimeOffset DeadlineUtc { get; set; }

        public bool LangInCN { get; set; } = true;
    }

    /// <summary>
    /// 序列里的一步。<see cref="Kind"/> **逐步可选**,这正是它相对 composer 泛化的地方 ——
    /// composer 的每一步恒为 <c>GhCode</c>。
    /// </summary>
    public sealed class RouterSequenceStep
    {
        /// <summary><c>Operation</c> / <c>CSharpCode</c> / <c>GhCode</c>。字符串编码,拒绝整数。</summary>
        public string Kind { get; set; } = "";

        public string OperationName { get; set; } = "";

        /// <summary>精确版本。不接受范围,也不接受「最新」—— 与单发算子同一条规则。</summary>
        public string OperationVersion { get; set; } = "";

        public JObject? Parameters { get; set; }

        public string FullCode { get; set; } = "";

        public long ExpectedGeneration { get; set; }

        /// <summary>
        /// Operation steps only: the step's envelope <c>KeepInputs</c> (host-integration 9.2). Null = keep; omitted
        /// on the wire when null. Sent only to a Router reporting <see cref="RouterStatus.OperationKeepInputsFeature"/>.
        /// </summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public bool? KeepInputs { get; set; }

        public string Description { get; set; } = "";
    }

    /// <summary>
    /// 序列的线上结果。**一份聚合结果**,不是 N 份 —— 这正是它相对 harness 侧循环省下的东西。
    /// </summary>
    public sealed class RouterSequenceResult
    {
        public bool Ok { get; set; }

        public int CompletedSteps { get; set; }

        /// <summary>第一个失败步的下标;全成功为 -1。</summary>
        public int FailedStepIndex { get; set; } = -1;

        public string ErrorCode { get; set; } = "";

        public string ErrorDetail { get; set; } = "";

        public ExecutionReport[] Reports { get; set; } = Array.Empty<ExecutionReport>();

        /// <summary>被锁定的目标。首步确立,此后不变;中途漂移整条以 <c>TargetChanged</c> 失败。</summary>
        public SkillRunTargetInfo? Target { get; set; }
    }

    /// <summary>一次运行的线上快照。断线重连后用它取回状态或终态。</summary>
    public sealed class RouterRunSnapshot
    {
        public Guid RunId { get; set; }

        /// <summary><c>Running</c> 或 <c>Terminal</c>。</summary>
        public string State { get; set; } = "";

        public DateTimeOffset StartedUtc { get; set; }

        public DateTimeOffset? CompletedUtc { get; set; }

        public ExecutionReport? Report { get; set; }
    }

    /// <summary>Router 健康。**全是有界计数** —— 不返回任何会随运行时长增长的集合。</summary>
    public sealed class RouterStatus
    {
        /// <summary><c>Started</c> / <c>Listening</c> / <c>ShuttingDown</c> / <c>Terminated</c>。</summary>
        public string State { get; set; } = "";

        public int ActiveRuns { get; set; }
        public int MaxActiveRuns { get; set; }
        public int TerminalRuns { get; set; }
        public DateTimeOffset StartedUtc { get; set; }
        public string Version { get; set; } = "";

        /// <summary>Feature marker: CSharpCode runs accept <see cref="SkillRunRequest.SupportFiles"/> (multi-file code packages).</summary>
        public const string CSharpCodePackageFeature = "CSharpCodePackage";

        /// <summary>
        /// Feature marker: this Router binds the observed-effect fields of <see cref="EffectSet"/>
        /// (ModifiedCount, RolledBack, ObservedKinds, ...). An older Router rejects them as unmapped fields, so a host that
        /// reports them ships with a Router advertising this marker; a code-run report without Effects stays unknown.
        /// </summary>
        public const string ObservedEffectsFeature = "ObservedEffects";

        /// <summary>
        /// Feature marker: Operation runs and sequence Operation steps accept the envelope field
        /// <see cref="Execution.SkillRunRequest.KeepInputs"/> and pass it to the host (host-integration 9.2).
        /// </summary>
        public const string OperationKeepInputsFeature = "OperationKeepInputs";

        /// <summary>ListInstances distinguishes failed/incomplete discovery from a confirmed empty host set.</summary>
        public const string AuthoritativeHostDiscoveryFeature = "AuthoritativeHostDiscovery";

        /// <summary>
        /// Capability markers this Router build implements; clients key optional request fields on these, never on
        /// <see cref="Version"/>. Bounded (a fixed set per build). Older clients ignore the field; older Routers omit it.
        /// </summary>
        public List<string> Features { get; set; } = new List<string>();
    }

    /// <summary>composer 的线上结果。</summary>
    public sealed class RouterComposerResult
    {
        public bool Ok { get; set; }
        public string DisplayLabel { get; set; } = "";
        public string OutputPath { get; set; } = "";
        public string Code { get; set; } = "";
        public ExecutionReport? Report { get; set; }
        public ExecutionReport? WireApplyReport { get; set; }
        public SkillRunTargetInfo? Target { get; set; }
    }

    /// <summary>第一跳响应帧。<see cref="RequestId"/> 原样回带,调用方据此把应答对上请求。</summary>
    public sealed class RouterResponseFrame
    {
        public int V { get; set; }

        public Guid RequestId { get; set; }

        public string Kind { get; set; } = "";

        public string Code { get; set; } = "";

        public string Detail { get; set; } = "";

        public ExecutionReport? Execution { get; set; }

        public RouterComposerResult? Composer { get; set; }

        public RouterSequenceResult? Sequence { get; set; }

        public RouterRunSnapshot? Run { get; set; }

        public RouterStatus? Router { get; set; }

        /// <summary><c>ListInstances</c> 的结果。按 (Kind, HostInstanceId) 确定性排序。</summary>
        public List<HostInstanceDescriptor>? Instances { get; set; }

        /// <summary>
        /// <c>DescribeCapabilities</c> 的结果:**router 本地**那份目录的实时投影。
        /// 只含 router 自己执行的算子;插件侧的算子仍由 <c>describe_capabilities</c> 操作回答。
        /// </summary>
        public Operations.CapabilityCatalog? Capabilities { get; set; }
    }
}
