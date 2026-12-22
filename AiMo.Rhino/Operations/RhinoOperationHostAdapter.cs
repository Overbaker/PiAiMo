// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using AiMo.Rhino.Pipeline;
using Rhino;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// Rhino 侧的咽喉点原语。
    ///
    /// **不走 <c>RhinoApp.ExecuteCommand</c>** —— typed operation 在一次 <c>InvokeAndWait</c> 内直接执行:
    /// 于是不需要武装闩(那是代码 lane 用来区分「谁触发了隐藏命令」的),跨 lane 的回调竞态从根上消失,
    /// 集中 undo 记录也不再嵌套在命令自己的记录里。
    /// </summary>
    sealed class RhinoOperationHostAdapter : IOperationHostAdapter<RhinoOperationContext>
    {
        readonly OperationCatalog<RhinoOperationContext> catalog;
        readonly RhinoDocumentSource documents = new RhinoDocumentSource();

        public RhinoOperationHostAdapter(OperationCatalog<RhinoOperationContext> catalog)
        {
            this.catalog = catalog;
        }

        public void InvokeOnHostThread(Action action) => RhinoUiThread.Dispatcher.Invoke(action);

        public bool TryResolveTarget(
            ExecutionRequest request, CancellationToken cancellationToken,
            out RhinoOperationContext context, out string errorCode, out string detail)
        {
            context = null;
            errorCode = "";
            detail = "";

            // Host scope resolves no document (host-integration 9.6 / I1). OperationHost has already checked that
            // request.Scope equals the descriptor's scope, so this is dispatch by the operation's declared scope.
            // Before 9.6 this adapter refused every request without a document, which is why load_grasshopper had
            // to be registered RhinoDocument-scoped although it touches no document.
            if (request.Scope == TargetScope.Host)
            {
                context = new RhinoOperationContext(null, request.RunId, catalog, cancellationToken)
                {
                    ExpectedGeneration = request.ExpectedGeneration,
                    KeepInputs = request.KeepInputs ?? ExecutionRequest.DefaultKeepInputs,
                };
                return true;
            }

            Guid documentId = request.Target.RhinoDocumentId;
            if (documentId == Guid.Empty)
            {
                errorCode = SkillErrorCodes.TargetInfoMissing;
                detail = "Operation request carries no target document.";
                return false;
            }

            RhinoDoc document = null;
            RhinoUiThread.Dispatcher.Invoke(new Action(() => document = documents.Find(documentId)));
            if (document == null)
            {
                // 会话捕获的文档已关闭或已漂移。**绝不改选别的文档** —— 那正是被删掉的静默回落。
                errorCode = SkillErrorCodes.TargetChanged;
                detail = documentId.ToString();
                return false;
            }

            context = new RhinoOperationContext(document, request.RunId, catalog, cancellationToken)
            {
                ExpectedGeneration = request.ExpectedGeneration,
                KeepInputs = request.KeepInputs ?? ExecutionRequest.DefaultKeepInputs,
            };
            return true;
        }

        /// <summary>
        /// 必须走 <see cref="RhinoOperationSupport.AllObjects"/>(即 <c>ICollection.CopyTo</c>),
        /// **不能用 <c>foreach doc.Objects</c>** —— 后者会跳过隐藏对象与关闭图层上的对象。
        ///
        /// 2026-08-10 真机实测这条差异的后果:在一个 15540 对象的文档上 `foreach` 只看得到 1367 个,
        /// 于是 `create_object` 建出来的对象若不在那 1367 里,前后两次快照都不含它 ——
        /// <c>EffectSet</c> 判为空 → <c>OperationHost</c> 不 <c>AdvanceGeneration</c> →
        /// **乐观并发保护静默失效**:两个 run 拿同一个 expectedGeneration 先后写同一批对象,
        /// 后者覆盖前者而双方都收到成功。
        ///
        /// 同一个坑在 `get_objects` 上暴露过一次并已改用 AllObjects(见 RhinoOperationSupport 的注释),
        /// 这里当时漏了。
        /// </summary>
        public IReadOnlyCollection<Guid> SnapshotObjectIds(RhinoOperationContext context)
        {
            if (context.Document == null) return Array.Empty<Guid>();
            return context.AllObjects().Select(item => item.Id).ToArray();
        }

        public IOperationUndoScope BeginUndo(RhinoOperationContext context, Guid runId, string label)
        {
            // Host scope: no document, so no document undo record.
            if (context.Document == null) return null;
            uint serial = context.Document.BeginUndoRecord(label);
            return serial == 0 ? null : new UndoScope(context.Document, serial);
        }

        public GroundingSummary CaptureGrounding(
            RhinoOperationContext context, GroundingMode mode, EffectSet effects)
        {
            if (mode == GroundingMode.None || context.Document == null)
            {
                return null;
            }
            // 四档语义(design §9):逐档叠加,不做「差不多就行」的近似 ——
            // 调用方按档位决定要不要再发一次查询,档位含糊会让它多跑一整轮。
            var grounding = new GroundingSummary
            {
                Target = context.Document.Path ?? context.Document.Name ?? "",
                DocumentObjectCount = context.Document.Objects.Count,
                ActiveView = context.Document.Views.ActiveView?.ActiveViewport?.Name ?? "",
                Summary = $"{context.Document.Objects.Count} objects",
            };

            if (mode >= GroundingMode.Delta && effects != null)
            {
                grounding.Summary += $"; +{effects.CreatedCount}/-{effects.DeletedCount}";
            }
            if (mode >= GroundingMode.Delta)
            {
                grounding.Selection = string.Join(" ", context.Document.Objects
                    .GetSelectedObjects(includeLights: false, includeGrips: false)
                    .Select(x => x.Id.ToString()));
            }
            if (mode == GroundingMode.Full)
            {
                // Full 才逐个列对象:这一段可以很长,尺寸由 GroundingLimits 统一封顶。
                //
                // 必须走 AllObjects():`.Select` 会走 ObjectTable 的 GetEnumerator()——
                // ObjectTable 只实现非泛型 ICollection,没有 IList<T> 快路径可走——
                // 于是隐藏对象与关闭图层上的对象会静默缺席(实测 15540 里只看到 1367)。
                // `foreach` 与 `.Select` 是同一个坑的两种写法,守卫两种都拦。
                grounding.CanvasSummary = string.Join("\n", context.AllObjects()
                    .Select(x => $"{x.Id} {x.ObjectType} {context.Document.Layers[x.Attributes.LayerIndex].FullPath} {x.Attributes.Name ?? ""}"));
            }
            return grounding;
        }

        /// <summary>Host scope has no document lifetime: its generation is the constant 1, as on the GH side.</summary>
        public long CurrentGeneration(RhinoOperationContext context) =>
            context.Document == null ? 1 : RhinoTargetGenerations.Current(context.Document.RuntimeSerialNumber);

        public void AdvanceGeneration(RhinoOperationContext context)
        {
            if (context.Document != null) RhinoTargetGenerations.Advance(context.Document.RuntimeSerialNumber);
        }

        public void BeginInPlaceTracking(RhinoOperationContext context)
        {
            if (context.Document != null)
                context.InPlaceMark = RhinoInPlaceChanges.Current(context.Document.RuntimeSerialNumber);
        }

        /// <summary>Tracked for document scopes; Host scope has no document whose properties could change.</summary>
        public bool HasInPlaceChanges(RhinoOperationContext context) =>
            context.Document != null
            && RhinoInPlaceChanges.Current(context.Document.RuntimeSerialNumber) != context.InPlaceMark;

        sealed class UndoScope : IOperationUndoScope
        {
            readonly RhinoDoc document;
            readonly uint serial;
            bool closed;

            public UndoScope(RhinoDoc document, uint serial)
            {
                this.document = document;
                this.serial = serial;
            }

            public bool IsOpen => !closed;

            public void Rollback()
            {
                Close();
                document.Undo();
            }

            public void Dispose() => Close();

            void Close()
            {
                if (closed) return;
                closed = true;
                document.EndUndoRecord(serial);
            }
        }
    }
}
