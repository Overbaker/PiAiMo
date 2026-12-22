// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using Newtonsoft.Json.Linq;

namespace AiMo.Router.Core.Sequence
{
    /// <summary>
    /// 一次序列失败之后怎么办。**必须由请求显式声明**,不由 <c>finally</c> 决定 ——
    /// composer 那处硬编码的 <c>finally</c> 还原用 <c>CancellationToken.None</c>、
    /// 且还原过程抛出的异常会**盖掉**原始失败,通用路径不继承它。
    /// </summary>
    public enum SequenceFailurePolicy
    {
        /// <summary>失败即停,后续步骤不执行。已完成的步骤**留在原地**。</summary>
        Abort = 0,

        /// <summary>记下失败继续往下跑。每一步的报告都在结果里,调用方自己判断整体成败。</summary>
        Continue = 1,

        /// <summary>
        /// 回滚已执行的步骤。**当前被拒绝** —— 见 <see cref="SequenceRuntime"/> 上的说明:
        /// 每步各自一条 undo 记录时,回滚前序步骤只能调全局 <c>RhinoDoc.Undo()</c>,
        /// 而那撤的是**最后一条**记录、不保证是我们的。要诚实实现它得先有跨步 undo 事务。
        /// </summary>
        Rollback = 2,
    }

    /// <summary>
    /// 序列里的一步。<see cref="Kind"/> 逐步可选 —— 这正是「泛化 composer」的那一半:
    /// composer 的每一步恒为 <c>GhCode</c>,序列不作此假设。
    /// </summary>
    public sealed class SequenceStep
    {
        public ExecutionKind Kind { get; set; } = ExecutionKind.Operation;

        /// <summary><see cref="ExecutionKind.Operation"/> 用;其余种类必须为空。</summary>
        public string OperationName { get; set; } = "";

        /// <summary>精确版本,不接受范围也不接受「最新」 —— 与单发算子同一条规则。</summary>
        public string OperationVersion { get; set; } = "";

        public JObject? Parameters { get; set; }

        /// <summary>两条代码 lane 用;<see cref="ExecutionKind.Operation"/> 必须为空。</summary>
        public string FullCode { get; set; } = "";

        public long ExpectedGeneration { get; set; }

        /// <summary>
        /// Operation steps only: the step's envelope <c>KeepInputs</c> (host-integration 9.2), passed to the host
        /// unchanged. Null = keep. Omitted on the wire when null.
        /// </summary>
        [Newtonsoft.Json.JsonProperty(NullValueHandling = Newtonsoft.Json.NullValueHandling.Ignore)]
        public bool? KeepInputs { get; set; }

        /// <summary>本步的人类可读标签,进报告用。</summary>
        public string Description { get; set; } = "";
    }

    /// <summary>
    /// 一次序列调用。身份与 deadline 在**序列级**声明后逐步透传 ——
    /// 与 composer 同一理由:每一步都自建会话,漏带身份整条会在 ValidateRequest 处被判 InvalidRequest。
    /// </summary>
    public sealed class SequenceCommand
    {
        public Guid RunId { get; set; }

        /// <summary>目标宿主实例。必填:分步之间换进程,后一步会去改前一步根本没碰过的文档。</summary>
        public Guid HostInstanceId { get; set; }

        public string AgentId { get; set; } = "";

        public string ConversationId { get; set; } = "";

        public SequenceFailurePolicy OnFailure { get; set; } = SequenceFailurePolicy.Abort;

        public SkillRunTargetSelector Target { get; set; } = new SkillRunTargetSelector();

        public SequenceStep[] Steps { get; set; } = Array.Empty<SequenceStep>();

        /// <summary>
        /// **整个序列共用一个绝对截止时间**,逐步原样透传,不做每步预算。
        /// 每步预算是一个新概念,而调用方本来就是按「这件事整体给多少时间」思考的;
        /// 真超时了,结果里的 <see cref="SequenceResult.FailedStepIndex"/> 会指出停在哪一步。
        /// </summary>
        public DateTimeOffset DeadlineUtc { get; set; }

        public bool LangInCN { get; set; } = true;
    }

    /// <summary>
    /// 序列的聚合结果。**一份**,不是 N 份 —— 这正是序列相对 harness 侧循环省下的东西。
    /// </summary>
    public sealed class SequenceResult
    {
        public bool Ok { get; set; }

        /// <summary>成功完成的步数。<c>Continue</c> 策略下它可能小于报告数。</summary>
        public int CompletedSteps { get; set; }

        /// <summary>第一个失败步的下标;全成功时为 -1。</summary>
        public int FailedStepIndex { get; set; } = -1;

        public string ErrorCode { get; set; } = "";

        public string ErrorDetail { get; set; } = "";

        /// <summary>逐步报告,顺序与请求一致。<c>Abort</c> 下在失败步截断。</summary>
        public ExecutionReport[] Reports { get; set; } = Array.Empty<ExecutionReport>();

        /// <summary>被锁定的目标。首步确立,此后不变。</summary>
        public SkillRunTargetInfo? Target { get; set; }

        public static SequenceResult Failed(string code, string detail, int stepIndex = -1) => new SequenceResult
        {
            Ok = false,
            ErrorCode = code,
            ErrorDetail = detail,
            FailedStepIndex = stepIndex,
        };
    }

    /// <summary>一步失败时携带稳定码往上抛。<see cref="Composer.ComposerFailure"/> 由它派生。</summary>
    public class SequenceFailure : Exception
    {
        public SequenceFailure(string code, string detail) : base(detail)
        {
            Code = code;
        }

        public string Code { get; }
    }

    /// <summary>
    /// 目标锁定:首次执行的报告必须带回 <see cref="SkillRunTargetInfo"/>,否则 <c>TargetInfoMissing</c>;
    /// 此后每一步都必须命中同一 <c>DocumentId+InstanceId</c>,漂移即 <c>TargetChanged</c>。
    ///
    /// 从 composer 上提而来 —— 它本来就是「整个序列期间不释放的目标锁」,只是当时只服务三步 apply。
    /// </summary>
    public sealed class SequenceTargetLock
    {
        (Guid Document, Guid Instance)? locked;

        public SkillRunTargetInfo? Target { get; private set; }

        public void Observe(ExecutionReport report)
        {
            SkillRunTargetInfo? info = report.TargetInfo;
            if (info == null)
            {
                throw new SequenceFailure(SkillErrorCodes.TargetInfoMissing,
                    "Execution report carries no target metadata; cannot lock the sequence target.");
            }
            var key = (info.DocumentId, info.InstanceId);
            if (locked == null)
            {
                locked = key;
                Target = info;
                return;
            }
            if (!locked.Value.Equals(key))
            {
                throw new SequenceFailure(SkillErrorCodes.TargetChanged,
                    $"Sequence locked {locked.Value.Document}/{locked.Value.Instance} "
                        + $"but this step hit {key.DocumentId}/{key.InstanceId}.");
            }
            Target = info;
        }
    }
}
