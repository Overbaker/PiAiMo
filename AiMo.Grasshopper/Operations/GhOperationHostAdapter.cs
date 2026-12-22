// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using AiMo.Grasshopper.Pipeline;
using Grasshopper;
using Grasshopper.Kernel;
using Rhino;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>
    /// GH 侧的咽喉点原语。与 Rhino 侧同一套固定顺序,差别只在三处宿主事实:
    ///
    /// 1. **画布变更必须在解算里生效**:GH 的对象增删要经 <c>ScheduleSolution</c> 才算数,
    ///    否则下游参数还停在旧值上,而报告已经说"改完了"。
    /// 2. **没有宿主级 undo**:GH 不提供 <c>BeginUndoRecord</c> 那样的记录,故这里开的是画布自己的
    ///    undo 记录(<c>GH_Document.UndoUtil</c>),回滚即 <c>Undo()</c>。
    /// 3. **effects 用画布对象 id 集合差**,与 Rhino 侧用文档对象 id 同构。
    /// </summary>
    sealed class GhOperationHostAdapter : IOperationHostAdapter<GhOperationContext>
    {
        readonly OperationCatalog<GhOperationContext> catalog;
        readonly GhRhinoDocumentSource rhinoDocuments = new GhRhinoDocumentSource();

        public GhOperationHostAdapter(OperationCatalog<GhOperationContext> catalog)
        {
            this.catalog = catalog;
        }

        public void InvokeOnHostThread(Action action) => GhUiThread.Dispatcher.Invoke(action);

        public bool TryResolveTarget(
            ExecutionRequest request, CancellationToken cancellationToken,
            out GhOperationContext context, out string errorCode, out string detail)
        {
            context = null;
            errorCode = "";
            detail = "";

            Guid documentId = request.Target.DocumentId;
            GH_Document document = null;
            RhinoDoc rhinoDocument = null;
            GhUiThread.Dispatcher.Invoke(() =>
            {
                document = FindDocument(documentId);
                rhinoDocument = rhinoDocuments.Find(request.Target.RhinoDocumentId);
            });

            // Dispatch by the operation's scope (OperationHost has verified request.Scope equals the descriptor's):
            // Host operations (gh_create_document, gh_open_document_path) resolve no canvas, even if the request
            // happens to carry a document id, and never bind the active canvas (host-integration 9.6 / I1).
            if (request.Scope == TargetScope.Host)
            {
                context = new GhOperationContext(null, rhinoDocument, request.RunId, catalog, cancellationToken);
                return true;
            }
            if (documentId == Guid.Empty)
            {
                errorCode = SkillErrorCodes.TargetInfoMissing;
                detail = "Operation request carries no target Grasshopper document.";
                return false;
            }
            if (document == null)
            {
                errorCode = SkillErrorCodes.TargetChanged;
                detail = documentId.ToString();
                return false;
            }

            context = new GhOperationContext(document, rhinoDocument, request.RunId, catalog, cancellationToken);
            return true;
        }

        static GH_Document FindDocument(Guid documentId)
        {
            if (documentId == Guid.Empty) return null;
            GH_DocumentServer server = Instances.DocumentServer;
            if (server == null) return null;
            // 按 id 精确匹配;找不到就 null,**绝不改用活动画布**。
            return server.FirstOrDefault(doc => doc.DocumentID == documentId);
        }

        public IReadOnlyCollection<Guid> SnapshotObjectIds(GhOperationContext context) =>
            context.Document == null
                ? Array.Empty<Guid>()
                : context.Document.Objects.Select(x => x.InstanceGuid).ToList();

        public IOperationUndoScope BeginUndo(GhOperationContext context, Guid runId, string label)
        {
            if (context.Document == null) return null;
            context.Document.UndoUtil.RecordEvent(label);
            return new CanvasUndoScope(context.Document);
        }

        public GroundingSummary CaptureGrounding(
            GhOperationContext context, GroundingMode mode, EffectSet effects)
        {
            if (mode == GroundingMode.None || context.Document == null)
            {
                return null;
            }
            var grounding = new GroundingSummary
            {
                Target = context.Document.DisplayName ?? "",
                DocumentObjectCount = context.Document.ObjectCount,
                Summary = $"{context.Document.ObjectCount} canvas objects",
            };
            if (mode >= GroundingMode.Delta && effects != null)
            {
                grounding.Summary += $"; +{effects.CreatedCount}/-{effects.DeletedCount}";
            }
            if (mode == GroundingMode.Full)
            {
                grounding.CanvasSummary = string.Join("\n", context.Document.Objects
                    .Select(x => $"{x.InstanceGuid} {x.Name} {x.NickName}"));
            }
            return grounding;
        }

        public long CurrentGeneration(GhOperationContext context) =>
            context.Document == null ? 1 : GhTargetGenerations.Current(context.Document.DocumentID);

        public void AdvanceGeneration(GhOperationContext context)
        {
            if (context.Document != null) GhTargetGenerations.Advance(context.Document.DocumentID);
        }

        public void BeginInPlaceTracking(GhOperationContext context)
        {
            // 显式空实现,不是忘了写。
        }

        /// <summary>
        /// **GH 侧暂不跟踪原地变更,恒 false。**
        ///
        /// 这不是"不需要",而是本 change 的范围只含 Rhino 侧:
        /// <c>gh_set_parameter_value</c> 这类改了画布状态却不增删组件的操作,今天同样落在
        /// 乐观并发之外。要修得先决定拿 GH 的哪个通知面当"文档变了"的判据
        /// (SolutionEnd 会因重算而误报,ObjectChanged 又不覆盖参数持久值),那是另一个 change 的事。
        ///
        /// 之所以显式实现而不是靠默认实现落到 false:默认实现会让这条限制**看不见** ——
        /// 下一个人读接口时以为 GH 已经跟踪了。
        /// </summary>
        public bool HasInPlaceChanges(GhOperationContext context) => false;

        /// <summary>
        /// 画布 undo。GH 的撤销栈是文档自己的,故回滚 = 让文档撤一步。
        /// <c>Dispose</c> 不做任何事:没有需要闭合的宿主记录,而重复 <c>Undo()</c> 会多撤一步用户的操作。
        /// </summary>
        sealed class CanvasUndoScope : IOperationUndoScope
        {
            readonly GH_Document document;
            bool rolledBack;

            public CanvasUndoScope(GH_Document document) => this.document = document;

            public bool IsOpen => !rolledBack;

            public void Rollback()
            {
                if (rolledBack) return;
                rolledBack = true;
                document.Undo();
            }

            public void Dispose()
            {
            }
        }
    }
}
