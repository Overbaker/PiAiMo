// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Threading;
using AiMo.Common.Execution;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Operations
{
    /// <summary>
    /// 宿主适配:咽喉点需要的原语。实现方(Rhino / GH)只提供这些,**顺序不归它们管**。
    /// </summary>
    public interface IOperationHostAdapter<TContext>
    {
        /// <summary>在宿主 UI 线程上同步执行。RhinoCommon / GH 文档 API 只能在那里碰。</summary>
        void InvokeOnHostThread(Action action);

        /// <summary>
        /// 复验会话目标并产出执行上下文。失败给稳定码。
        /// 取消令牌随上下文下传,好让批量 handler 在条目之间自检(design §6.4 第三个检查点)。
        ///
        /// Dispatch by scope: <see cref="OperationHost{TContext}"/> calls this only after verifying
        /// <c>request.Scope</c> equals the operation descriptor's scope, so <c>request.Scope</c> here is the
        /// descriptor's. <c>Host</c> SHALL NOT resolve a document (the context carries none); document scopes
        /// resolve exactly the frozen document and never fall back to an active one (host-integration 9.6 / I1).
        /// </summary>
        bool TryResolveTarget(
            ExecutionRequest request, CancellationToken cancellationToken,
            out TContext context, out string errorCode, out string detail);

        /// <summary>目标当前的对象 id 全集,用于集合差推导 EffectSet。只读操作不会被调用。</summary>
        IReadOnlyCollection<Guid> SnapshotObjectIds(TContext context);

        /// <summary>开 undo 记录。返回 null 表示未能开成(报告据此给 Complete=false)。</summary>
        IOperationUndoScope? BeginUndo(TContext context, Guid runId, string label);

        GroundingSummary? CaptureGrounding(TContext context, GroundingMode mode, EffectSet? effects);

        /// <summary>目标当前世代。乐观并发比对用。</summary>
        long CurrentGeneration(TContext context);

        /// <summary>EffectSet 非空、或存在原地变更时推进世代。</summary>
        void AdvanceGeneration(TContext context);

        /// <summary>
        /// 开始跟踪**原地变更** —— 改了文档持久状态但不增删任何对象 id 的那类修改
        /// (属性、UserString、图层属性)。只在 mutating 路径、进宿主线程后调用一次。
        /// </summary>
        void BeginInPlaceTracking(TContext context);

        /// <summary>
        /// 自上次 <see cref="BeginInPlaceTracking"/> 起是否发生过原地变更。
        ///
        /// **必须显式实现,不许靠默认实现落到 false**:恒 false 的宿主等于把该宿主上所有
        /// 属性级修改排除在乐观并发之外,而那正是两个 run 拿同一个世代静默互盖的形状。
        /// 若某个宿主暂时确实不跟踪,在实现处写明为什么。
        /// </summary>
        bool HasInPlaceChanges(TContext context);
    }

    public interface IOperationUndoScope : IDisposable
    {
        bool IsOpen { get; }
        void Rollback();
    }

    /// <summary>
    /// 操作分派的**唯一**咽喉点。handler 只返回 typed payload —— 它不构造报告、不开 undo、
    /// 不收 effects、不抓 grounding。这些全在这里按固定顺序做,于是新增一个操作**自动**获得
    /// 全部语义,而不是靠每个 handler 自觉。(这条是从 rhinomcp 的 dispatch choke point 学来的。)
    ///
    /// 固定顺序见 design §3;任何一步失败都产出**恰好一个**终态报告。
    /// </summary>
    public sealed class OperationHost<TContext>
    {
        readonly OperationCatalog<TContext> catalog;
        readonly IOperationHostAdapter<TContext> adapter;

        public OperationHost(OperationCatalog<TContext> catalog, IOperationHostAdapter<TContext> adapter)
        {
            this.catalog = catalog ?? throw new ArgumentNullException(nameof(catalog));
            this.adapter = adapter ?? throw new ArgumentNullException(nameof(adapter));
        }

        public ExecutionReport Execute(ExecutionRequest request, CancellationToken cancellationToken)
        {
            Guid runId = request.RunId;

            PreparedOperation<TContext> prepared;
            try
            {
                // 解析 + 绑定在最前:参数错的请求不该先去占住目标。
                prepared = catalog.Prepare(request.OperationName, request.OperationVersion, request.Parameters);
            }
            catch (OperationLookupException ex)
            {
                return Fault(runId, ex.Code, ex.Message);
            }

            OperationDescriptor descriptor = prepared.Descriptor;
            if (descriptor.Scope != request.Scope)
            {
                return Fault(runId, SkillErrorCodes.OperationTargetMismatch,
                    $"Operation '{descriptor.Key}' targets {descriptor.Scope}, session is {request.Scope}.");
            }

            // 检查点 1/4:入队与取目标之前。此刻还什么都没占,退出最干净。
            if (cancellationToken.IsCancellationRequested)
            {
                return Cancelled(runId);
            }
            // Scope was checked above, so the adapter dispatches on the descriptor's scope (Host resolves no document).
            if (!adapter.TryResolveTarget(request, cancellationToken,
                    out TContext context, out string targetError, out string targetDetail))
            {
                return Fault(runId, targetError, targetDetail);
            }

            bool mutating = descriptor.Mutability == OperationMutability.Mutating;
            if (mutating)
            {
                // ExpectedGeneration == 0 means "not supplied": the operation runs at the current generation (owner decision
                // 2026-10-13). Rhino and Grasshopper run one write per document at a time, so there is no concurrent writer
                // for a caller-chosen generation to guard against. An explicit value is still compared.
                long actual = adapter.CurrentGeneration(context);
                if (request.ExpectedGeneration != 0 && actual != request.ExpectedGeneration)
                {
                    ExecutionReport mismatch = Fault(runId, SkillErrorCodes.TargetGenerationMismatch,
                        request.ExpectedGeneration == 0
                            ? $"A mutating operation requires an exact expectedGeneration; the target is at generation {actual}."
                            : $"Target is at generation {actual}, request expected {request.ExpectedGeneration}.");
                    // 正是这条失败最需要把当前世代**结构化**地给回去 —— 调用方要拿它重试,
                    // 不该被迫去解析那句英文。
                    mismatch.TargetInfo = GenerationOnly(actual);
                    return mismatch;
                }
            }

            // 检查点 2/4:进 UI 委托之前。再往后就要占住 UI 线程了。
            if (cancellationToken.IsCancellationRequested)
            {
                return Cancelled(runId);
            }

            object? payload = null;
            EffectSet? effects = null;
            GroundingSummary? grounding = null;
            UndoInfo? undoInfo = null;
            string? faultCode = null;
            string faultDetail = "";
            long finalGeneration = 0;

            adapter.InvokeOnHostThread(() =>
            {
                // The UI queue may have waited past cancellation after the pre-dispatch check.
                // Refuse before snapshots, undo, or the handler can touch the document.
                if (cancellationToken.IsCancellationRequested)
                {
                    faultCode = SkillErrorCodes.ExecutionCancelled;
                    return;
                }
                IReadOnlyCollection<Guid> before = mutating
                    ? adapter.SnapshotObjectIds(context)
                    : Array.Empty<Guid>();

                if (mutating) adapter.BeginInPlaceTracking(context);

                IOperationUndoScope? undo = mutating
                    ? adapter.BeginUndo(context, runId, $"AiMo {descriptor.Name}")
                    : null;
                try
                {
                    if (descriptor.Name == "set_object_user_strings" && undo == null)
                        throw new OperationRefusalException("tag_objects_undo_required", "A dedicated undo record is required; no tags were written.");
                    payload = prepared.Invoke(context);
                    // 检查点 4/4:handler 返回后。批量 handler 在条目之间自检(检查点 3/4),
                    // 用的是上下文里那个同一个令牌。
                    cancellationToken.ThrowIfCancellationRequested();
                }
                catch (OperationCanceledException)
                {
                    faultCode = SkillErrorCodes.ExecutionCancelled;
                    undo?.Rollback();
                }
                catch (Exception ex)
                {
                    faultCode = ex is OperationRefusalException refusal ? refusal.Code
                        : ex is OperationBindingException
                        ? SkillErrorCodes.InvalidOperationParameters
                        : ex is DocumentSaveAsRequiredException && descriptor.Name == "gh_save_document"
                            ? SkillErrorCodes.DocumentSaveAsRequired
                            : ex is TargetGenerationMismatchException
                                ? SkillErrorCodes.TargetGenerationMismatch : SkillErrorCodes.OperationExecutionFailed;
                    faultDetail = ex.ToString();
                    // handler 永不自己回滚:回滚是咽喉点的职责,否则每个 handler 都得记得做,
                    // 而漏掉的那个会把文档留在半改状态。
                    undo?.Rollback();
                }
                finally
                {
                    if (mutating)
                    {
                        // 无论成败都算最终 effects —— 回滚不完整时的残留必须可见,不能被掩盖。
                        effects = EffectSet.FromSnapshots(before, adapter.SnapshotObjectIds(context));
                        undoInfo = new UndoInfo
                        {
                            RunId = runId,
                            // 本 change 一律报 false(Boss 定案):与 code lane 保持一致的表述,
                            // 避免同一份报告里两条 lane 给出不同含义的 Complete。
                            Complete = false,
                            Label = $"AiMo {descriptor.Name}",
                        };
                    }
                    undo?.Dispose();
                    grounding = GroundingLimits.Clamp(
                        adapter.CaptureGrounding(context, request.GroundingMode, effects), request.GroundingMode);
                    // EffectSet 比的是**对象 id 集合**,所以只改属性/UserString/图层属性时它恒为空。
                    // 光看它就等于「纯属性修改的世代永不推进」—— 两个 run 拿同一个 expectedGeneration
                    // 先后写同一批属性,后者静默覆盖前者,而双方都收到成功。
                    // 反过来也不能「mutating 一律推进」:全部条目被跳过、可选写入未触发的那些操作
                    // 什么都没改,推进世代只会无谓作废调用方手里的那个值。
                    //
                    // **失败且已回滚的路径仍然推进,这是有意的。** 那种情况下净状态可能没变,
                    // 于是这一次推进是"多余"的 —— 代价是调用方在一条**失败**报告之后多取一次世代。
                    // 反过来的做法(信任回滚干净、因而不推进)代价是:回滚不完整时残留的属性改动
                    // 对下一个写入者完全不可见,于是它拿着旧世代直接覆盖。本仓恰恰不信任回滚完整性 ——
                    // 上面 UndoInfo.Complete 一律硬编码 false 就是这个立场。两个方向不对称,取安全那侧。
                    if (mutating && ((effects != null && !effects.IsEmpty) || adapter.HasInPlaceChanges(context)))
                    {
                        adapter.AdvanceGeneration(context);
                    }
                    // 回报**执行后**的世代:调用方拿它作为下一次 expectedGeneration。
                    // 放在咽喉点意味着每个操作自动带上,不靠 handler 或管道层自觉。
                    finalGeneration = adapter.CurrentGeneration(context);
                }
            });

            if (faultCode != null)
            {
                ExecutionReport failure = Fault(runId,
                    faultCode,
                    faultDetail,
                    faultCode == SkillErrorCodes.ExecutionCancelled ? ExecutionStatus.Cancelled : ExecutionStatus.Failed);
                failure.Effects = effects;
                failure.Grounding = grounding;
                failure.UndoInfo = undoInfo;
                failure.TargetInfo = GenerationOnly(finalGeneration);
                return failure;
            }

            ExecutionReport report = ExecutionReport.Succeeded(runId);
            report.ConversationId = request.ConversationId;
            report.Payload = payload == null ? null : JObject.FromObject(payload, Transport.ControlJson.Serializer);
            report.Effects = effects;
            report.Grounding = grounding;
            report.UndoInfo = undoInfo;
            report.TargetInfo = GenerationOnly(finalGeneration);
            report.Summary = descriptor.Key;
            return report;
        }

        /// <summary>只带世代:身份字段由管道层用会话目标补齐(见 <see cref="Targeting.SkillRunTargetInfo.WithGeneration"/>)。</summary>
        static Targeting.SkillRunTargetInfo? GenerationOnly(long generation) =>
            generation == 0 ? null : new Targeting.SkillRunTargetInfo { TargetGeneration = generation };

        static ExecutionReport Cancelled(Guid runId) =>
            ExecutionReport.Fault(runId, ExecutionStatus.Cancelled, SkillErrorCodes.ExecutionCancelled);

        static ExecutionReport Fault(Guid runId, string code, string detail,
            ExecutionStatus status = ExecutionStatus.Failed) =>
            ExecutionReport.Fault(runId, status, code, detail);
    }
}
