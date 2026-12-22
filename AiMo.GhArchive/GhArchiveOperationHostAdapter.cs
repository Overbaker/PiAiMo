// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Threading;
using AiMo.Common.Canvas;
using AiMo.Common.Execution;
using AiMo.Common.Operations;

namespace AiMo.GhArchive
{
    /// <summary>
    /// 离线归档的宿主适配。与 Rhino / GH 那两份形成对照：那边每个原语都要跨 UI 线程去碰活体文档，
    /// 这边**一个活体状态都没有** —— 没有文档、没有租约、没有 UI 线程、没有世代。
    ///
    /// 只读路径实际会用到的只有 <see cref="InvokeOnHostThread"/>、<see cref="TryResolveTarget"/>、
    /// <see cref="CaptureGrounding"/> 与 <see cref="CurrentGeneration"/>
    /// （其余几个在 <c>OperationHost</c> 里全在 <c>mutating</c> 分支内）。
    /// </summary>
    public sealed class GhArchiveOperationHostAdapter : IOperationHostAdapter<GhArchiveOperationContext>
    {
        /// <summary>没有 UI 线程可进,原地跑。这正是这条 lane 不受宿主忙闲影响的原因。</summary>
        public void InvokeOnHostThread(Action action) => action();

        /// <summary>
        /// 无目标可解析,因此**恒成立**。参数校验(路径必须全限定、存在、以 .gh/.ghx 结尾)
        /// 归 <see cref="GhArchivePath"/>,在绑定期就做完了,不在这里重复一遍。
        /// </summary>
        public bool TryResolveTarget(
            ExecutionRequest request, CancellationToken cancellationToken,
            out GhArchiveOperationContext context, out string errorCode, out string detail)
        {
            context = new GhArchiveOperationContext(request.RunId, cancellationToken);
            errorCode = "";
            detail = "";
            return true;
        }

        /// <summary>
        /// 没有目标就没有可 grounding 的东西。返回 null 而不是一份空摘要 ——
        /// 空摘要会被读成「看过了,什么都没有」,而事实是「这里根本没有可看的文档」。
        /// </summary>
        public GroundingSummary? CaptureGrounding(
            GhArchiveOperationContext context, GroundingMode mode, EffectSet? effects) => null;

        /// <summary>没有目标就没有世代。恒 0,且因为本组全是只读操作,它永远不参与乐观并发比对。</summary>
        public long CurrentGeneration(GhArchiveOperationContext context) => 0;

        // ---------------------------------------------------------------- 仅 mutating 路径可达
        //
        // 下面五个在只读路径上不可达。**一律抛而不是返回空值**:
        // 返回空值时,一条被误加进本组的 mutating 操作会拿到一份 Complete=false 的假 undo
        // 与恒 0 的世代 —— 那正是两个 run 拿同一个世代静默互盖的形状,而且报告看上去完全正常。
        // 抛异常让这件事当场可见。这与 IOperationHostAdapter 对 HasInPlaceChanges 的既有立场一致:
        // 不许靠默认实现落到 false。

        public IReadOnlyCollection<Guid> SnapshotObjectIds(GhArchiveOperationContext context) =>
            throw new NotSupportedException(Unreachable(nameof(SnapshotObjectIds)));

        public IOperationUndoScope? BeginUndo(GhArchiveOperationContext context, Guid runId, string label) =>
            throw new NotSupportedException(Unreachable(nameof(BeginUndo)));

        public void BeginInPlaceTracking(GhArchiveOperationContext context) =>
            throw new NotSupportedException(Unreachable(nameof(BeginInPlaceTracking)));

        public bool HasInPlaceChanges(GhArchiveOperationContext context) =>
            throw new NotSupportedException(Unreachable(nameof(HasInPlaceChanges)));

        public void AdvanceGeneration(GhArchiveOperationContext context) =>
            throw new NotSupportedException(Unreachable(nameof(AdvanceGeneration)));

        static string Unreachable(string member) =>
            $"{member} is reachable only from the mutating path, and the offline archive lane registers " +
            "read-only operations exclusively. Reaching it means a mutating operation was added to " +
            "GhArchiveOperations; give it a host that actually has a document, undo stack and generation.";
    }
}
