// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Targeting;

namespace AiMo.Router.Core.Sequence
{
    /// <summary>
    /// 通用串行编排。**不是新造的编排机** —— 它是 composer 那台机器去掉三处写死的结果:
    /// 封闭的两值动作枚举、字面写死的步骤序列、恒为 <c>GhCode</c> 的步骤种类。
    ///
    /// 与 composer 同一条关键约束:每一步都经**注入的那条执行路径**跑,而不是自己 <c>new</c>
    /// 一个应用服务。自建服务意味着序列有自己的编译器、自己的缓存、自己的产物归属 ——
    /// 于是 router 的回收器看不见它的产物,它的目标锁也不受 router 的并发上限约束。
    ///
    /// 🔴 **回滚不做**(<see cref="SequenceFailurePolicy.Rollback"/> 在校验期即被拒)。
    /// 本轮定案是每步各自一条 undo 记录、不做跨步事务;而在那个前提下,回滚已完成的步骤
    /// 只能落到全局 <c>RhinoDoc.Undo()</c> 上 —— 它撤的是**最后一条**记录,不保证是我们那条。
    /// 序列执行期间用户或另一个 run 动过文档,回滚就会撤掉别人的工作。
    /// 竞品 REER 正是这么做的(超时后 <c>ActiveDoc.Undo()</c>),那是一处应当避开的缺陷,不是可借鉴的形状。
    /// </summary>
    public sealed class SequenceRuntime
    {
        readonly Func<SkillRunRequest, CancellationToken, Task<ExecutionReport>> execute;

        public SequenceRuntime(Func<SkillRunRequest, CancellationToken, Task<ExecutionReport>> execute)
        {
            this.execute = execute ?? throw new ArgumentNullException(nameof(execute));
        }

        public async Task<SequenceResult> RunAsync(SequenceCommand command, CancellationToken cancellationToken)
        {
            ArgumentNullException.ThrowIfNull(command);

            if (!Validate(command, out string code, out string detail))
            {
                return SequenceResult.Failed(code, detail);
            }

            var targetLock = new SequenceTargetLock();
            var reports = new List<ExecutionReport>(command.Steps.Length);
            int completed = 0;
            int failedIndex = -1;
            string failedCode = "";
            string failedDetail = "";

            for (int i = 0; i < command.Steps.Length; i++)
            {
                ExecutionReport report;
                try
                {
                    report = await StepAsync(command, command.Steps[i], targetLock, cancellationToken)
                        .ConfigureAwait(false);
                }
                catch (SequenceFailure failure)
                {
                    // 目标漂移这类失败没有报告可放 —— 记下下标与稳定码,按策略决定去留。
                    if (failedIndex < 0)
                    {
                        failedIndex = i;
                        failedCode = failure.Code;
                        failedDetail = failure.Message;
                    }
                    if (command.OnFailure == SequenceFailurePolicy.Abort)
                    {
                        break;
                    }
                    continue;
                }

                reports.Add(report);
                if (report.Success)
                {
                    completed++;
                    continue;
                }

                if (failedIndex < 0)
                {
                    failedIndex = i;
                    failedCode = report.ErrorCode;
                    failedDetail = report.ErrorDetail;
                }
                if (command.OnFailure == SequenceFailurePolicy.Abort)
                {
                    break;
                }
            }

            return new SequenceResult
            {
                Ok = failedIndex < 0,
                CompletedSteps = completed,
                FailedStepIndex = failedIndex,
                ErrorCode = failedCode,
                ErrorDetail = failedDetail,
                Reports = reports.ToArray(),
                Target = targetLock.Target,
            };
        }

        /// <summary>
        /// 形状校验。**在跑第一步之前做完** —— 一条步骤写歪了却已经改过文档,
        /// 比整条拒绝要坏得多。
        /// </summary>
        static bool Validate(SequenceCommand command, out string code, out string detail)
        {
            code = SkillErrorCodes.InvalidRequest;
            detail = "";

            if (command.Steps.Length == 0)
            {
                detail = "A sequence needs at least one step.";
                return false;
            }
            if (command.OnFailure == SequenceFailurePolicy.Rollback)
            {
                detail = "OnFailure=Rollback is not available: steps each take their own undo record, "
                    + "so rolling an earlier step back would call the document-wide undo and could "
                    + "discard work this sequence never touched. Use Abort and re-issue the corrective steps.";
                return false;
            }
            if (!Enum.IsDefined(typeof(SequenceFailurePolicy), command.OnFailure))
            {
                detail = $"Unknown failure policy '{command.OnFailure}'.";
                return false;
            }

            for (int i = 0; i < command.Steps.Length; i++)
            {
                SequenceStep step = command.Steps[i];
                if (!ExecutionKindPolicy.IsEnabled(step.Kind, out string kindError))
                {
                    code = kindError;
                    detail = $"Step {i}: execution kind '{step.Kind}' is not accepted.";
                    return false;
                }
                if (step.Kind == ExecutionKind.Operation)
                {
                    if (string.IsNullOrWhiteSpace(step.OperationName)
                        || string.IsNullOrWhiteSpace(step.OperationVersion))
                    {
                        detail = $"Step {i}: an Operation step needs both OperationName and OperationVersion.";
                        return false;
                    }
                    if (step.FullCode.Length > 0)
                    {
                        detail = $"Step {i}: an Operation step must not carry FullCode.";
                        return false;
                    }
                    continue;
                }
                if (string.IsNullOrWhiteSpace(step.FullCode))
                {
                    detail = $"Step {i}: a {step.Kind} step needs FullCode.";
                    return false;
                }
                if (step.OperationName.Length > 0)
                {
                    detail = $"Step {i}: a {step.Kind} step must not name an operation.";
                    return false;
                }
            }
            return true;
        }

        async Task<ExecutionReport> StepAsync(
            SequenceCommand command,
            SequenceStep step,
            SequenceTargetLock targetLock,
            CancellationToken cancellationToken)
        {
            var request = new SkillRunRequest
            {
                RunId = Guid.NewGuid(),
                HostInstanceId = command.HostInstanceId,
                AgentId = command.AgentId,
                ConversationId = command.ConversationId,
                Kind = step.Kind,
                OperationName = step.OperationName,
                OperationVersion = step.OperationVersion,
                Parameters = step.Parameters,
                FullCode = step.FullCode,
                ExpectedGeneration = ExpectedGenerationFor(command, step, targetLock),
                KeepInputs = step.KeepInputs,
                Target = TargetForNextStep(command, targetLock),
                DeadlineUtc = command.DeadlineUtc,
                Author = "aimo-sequence",
                Description = step.Description,
                LangInCN = command.LangInCN,
            };

            ExecutionReport report = await execute(request, cancellationToken).ConfigureAwait(false);
            // 失败的一步也要 Observe:它可能正是「目标漂移」本身,而那条要以 TargetChanged 报出来,
            // 不能被下一步继续沿用旧锁掩盖过去。报告没带目标信息时 Observe 自己会抛。
            if (report.Success)
            {
                targetLock.Observe(report);
            }
            return report;
        }

        /// <summary>
        /// 序列里的 <c>ExpectedGeneration</c> 表达的是「整条序列针对哪一版目标」—— 云端提交时把
        /// **同一个**提交前世代盖到每一步上(`sessions.ts` 也拒绝与当前世代不同的显式值)。
        /// 于是第一个真的改了文档的 mutating 步把世代推进后,后续 mutating 步若原样沿用,
        /// 必然以 <c>TargetGenerationMismatch</c> 失败:2026-09-23 真机 run b718a8f9 的
        /// 「analyze + 7×create_layer」序列就在第二个 create_layer 处中止,只留下半截图层。
        ///
        /// 修正:锁定目标后,凡是写着「序列起点世代」(或未写)的步骤,改用上一步成功报告回传的
        /// **执行后**世代。乐观并发并未放松 —— 链上的值只来自本序列自己的报告;序列之外的写入者
        /// 在两步之间推进了世代,下一步照样拿到不匹配而失败。调用方已显式逐步递增的值原样保留。
        ///
        /// This is the answer to host-integration 9.6 / P7 ("does Sequence maintain the generation"): yes, the chain
        /// is maintained inside the sequence from its own step reports, and optimistic concurrency still applies
        /// between steps (user decision Q3, 2026-09-25).
        /// </summary>
        static long ExpectedGenerationFor(SequenceCommand command, SequenceStep step, SequenceTargetLock targetLock)
        {
            long observed = targetLock.Target?.TargetGeneration ?? 0;
            if (observed == 0)
            {
                return step.ExpectedGeneration;
            }
            long baseline = command.Steps.Select(s => s.ExpectedGeneration).FirstOrDefault(g => g != 0);
            return step.ExpectedGeneration == 0 || step.ExpectedGeneration == baseline
                ? observed
                : step.ExpectedGeneration;
        }

        /// <summary>
        /// 锁定之后不再用调用方给的选择条件:多步序列必须打在同一份文档/组件上。
        /// 这条与 composer 逐字一致 —— 它本来就是同一个不变量。
        /// </summary>
        static SkillRunTargetSelector TargetForNextStep(SequenceCommand command, SequenceTargetLock targetLock)
        {
            SkillRunTargetInfo? locked = targetLock.Target;
            if (locked == null)
            {
                return command.Target;
            }
            return new SkillRunTargetSelector
            {
                Kind = command.Target.Kind,
                InstanceId = locked.InstanceId,
                DocumentId = locked.DocumentId,
                RhinoDocumentId = locked.RhinoDocumentId,
            };
        }
    }
}
