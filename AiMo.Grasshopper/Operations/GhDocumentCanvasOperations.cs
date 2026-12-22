// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Grasshopper;
using Grasshopper.Kernel;
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>画布与文档(7 条)。</summary>
    sealed class GhDocumentCanvasOperations : OperationGroup<GhOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.GhDocument;

        const int MaxImageEdge = 4096;
        const int MaxImageBytes = 8 * 1024 * 1024;

        // —— 参数 / 结果 ——

        public sealed class NoParameters
        {
        }

        /// <summary>
        /// 无参:GH 的 <c>DisplayName</c> 由文件路径派生、只读,给不了名字。
        /// 与其收一个**根本不会生效**的 name,不如不收 —— 沉默失效比报错更难查。
        /// </summary>
        public sealed class CreateDocumentParameters
        {
        }
        /// <summary>1.1.0 (host-integration 9.1): Persist is optional; omitted = associate for this session only.</summary>
        public sealed class AssociateParameters { public bool? Persist { get; set; } }
        public sealed class AssociateResult
        {
            public Guid DocumentId { get; set; }
            public Guid RhinoDocumentId { get; set; }
            public bool Persisted { get; set; }
        }

        public sealed class DocumentInfoResult
        {
            public Guid DocumentId { get; set; }
            public string Name { get; set; } = "";
            public string FilePath { get; set; } = "";
            public int ObjectCount { get; set; }
            public bool IsModified { get; set; }
        }

        public sealed class ComponentSummary
        {
            public Guid InstanceId { get; set; }
            public string Name { get; set; } = "";
            public string NickName { get; set; } = "";
            public Guid ComponentGuid { get; set; }
            public double PivotX { get; set; }
            public double PivotY { get; set; }
            public int InputCount { get; set; }
            public int OutputCount { get; set; }
        }

        public sealed class CanvasStateResult
        {
            public Guid DocumentId { get; set; }
            public ComponentSummary[] Components { get; set; } = Array.Empty<ComponentSummary>();
            public int TotalCount { get; set; }
            public bool Truncated { get; set; }
        }

        public sealed class ListComponentsParameters
        {
            public PageRequest? Page { get; set; }

            /// <summary>按名称/别名子串过滤(不区分大小写)。空 = 全部。</summary>
            public string Filter { get; set; } = "";
        }

        public sealed class ClearCanvasResult
        {
            public int RemovedCount { get; set; }
        }

        public sealed class CapturePreviewParameters
        {
            /// <summary>Pixels. Omitted (or ≤ 0) = 1600, capped at the edge limit.</summary>
            public int? Width { get; set; }

            /// <summary>Pixels. Omitted (or ≤ 0) = 1200, capped at the edge limit.</summary>
            public int? Height { get; set; }
        }

        public sealed class CapturePreviewResult
        {
            public string PngBase64 { get; set; } = "";
            public int Width { get; set; }
            public int Height { get; set; }
            /// <summary>画面只有背景(见 <see cref="PreviewBlankness"/>)。空图照常返回:它是记录「采集受阻」的证据。</summary>
            public bool? Blank { get; set; }
            public string Note { get; set; }

            /// <summary>
            /// 证据有效性:<c>valid</c> / <c>invalid_blank</c> / <c>unknown</c>(<see cref="PreviewBlankness.Validity"/>)。
            /// invalid_blank 的图不得作为视觉复核通过的依据;unknown = 判定未能执行,仍须真的读图。
            /// </summary>
            public string CaptureValidity { get; set; } = PreviewBlankness.ValidityUnknown;

            /// <summary>给出 <see cref="CaptureValidity"/> 的判定器版本(<see cref="PreviewBlankness.DetectorVersion"/>)。</summary>
            public string DetectorVersion { get; set; } = PreviewBlankness.DetectorVersion;
        }

        public sealed class LayoutParameters
        {
            /// <summary>列间距 / 行间距(画布像素)。Omitted = 160 / 90.</summary>
            public double? ColumnSpacing { get; set; }
            public double? RowSpacing { get; set; }

            /// <summary>每列组件数。&lt;1 时按对象总数开方取整。Omitted = the same square-root rule.</summary>
            public int? PerColumn { get; set; }
        }

        public sealed class LayoutResult
        {
            public int MovedCount { get; set; }
        }

        // —— 注册 ——

        protected override void Register()
        {
            Add<NoParameters, DocumentInfoResult>(
                "gh_get_document_info", "1.0.0", OperationMutability.ReadOnly,
                (context, _) => Describe(context.Document));

            Add<ListComponentsParameters, CanvasStateResult>(
                "gh_get_canvas_state", "1.0.0", OperationMutability.ReadOnly,
                (context, parameters) => Snapshot(context, parameters));

            // list 与 canvas_state 语义相同但上游是两条命令,故两条都注册 ——
            // 对等的口径是**名称对得上**,不是内部实现各不相同。
            Add<ListComponentsParameters, CanvasStateResult>(
                "gh_list_components", "1.0.0", OperationMutability.ReadOnly,
                (context, parameters) => Snapshot(context, parameters));

            Add<CapturePreviewParameters, CapturePreviewResult>(
                "gh_capture_preview", "1.1.0", OperationMutability.ReadOnly,
                Capture);

            Add<ClearCanvasParameters, ClearCanvasResult>(
                "gh_clear_canvas", "1.0.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    IGH_DocumentObject[] removable = context.Document.Objects
                        .Where(x => !parameters.KeepIds.Contains(x.InstanceGuid))
                        .ToArray();
                    context.Document.RemoveObjects(removable, update: false);
                    GhDocumentActivation.EnableThenNewSolution(context.Document);
                    return new ClearCanvasResult { RemovedCount = removable.Length };
                });

            Add<LayoutParameters, LayoutResult>(
                "gh_layout_components", "1.1.0", OperationMutability.Mutating,
                Layout);

            Add<AssociateParameters, AssociateResult>("gh_associate_rhino_document", "1.1.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    var relation = Pipeline.GhDocumentAssociations.Associate(context.Document, context.RhinoDocument, parameters.Persist == true);
                    return new AssociateResult { DocumentId = context.Document.DocumentID, RhinoDocumentId = relation.RhinoDocumentId, Persisted = parameters.Persist == true };
                });
        }

        public sealed class ClearCanvasParameters
        {
            /// <summary>保留这些组件(通常是 AiMo 自己的锚点组件 —— 清掉它会把会话一起清掉)。</summary>
            public Guid[] KeepIds { get; set; } = Array.Empty<Guid>();
        }

        // —— 实现 ——

        static DocumentInfoResult Describe(GH_Document document) => new DocumentInfoResult
        {
            DocumentId = document.DocumentID,
            Name = document.DisplayName ?? "",
            FilePath = document.FilePath ?? "",
            ObjectCount = document.ObjectCount,
            IsModified = document.IsModified,
        };

        static CanvasStateResult Snapshot(GhOperationContext context, ListComponentsParameters parameters)
        {
            IGH_DocumentObject[] all = context.Document.Objects
                .Where(x => string.IsNullOrEmpty(parameters.Filter)
                    || (x.Name ?? "").IndexOf(parameters.Filter, StringComparison.OrdinalIgnoreCase) >= 0
                    || (x.NickName ?? "").IndexOf(parameters.Filter, StringComparison.OrdinalIgnoreCase) >= 0)
                .ToArray();

            int offset = Math.Max(0, parameters.Page?.Offset ?? 0);
            int limit = parameters.Page?.Limit > 0 ? parameters.Page.Limit : CommonOperationDtos.DefaultPageSize;

            return new CanvasStateResult
            {
                DocumentId = context.Document.DocumentID,
                TotalCount = all.Length,
                Truncated = offset + limit < all.Length,
                Components = all.Skip(offset).Take(limit).Select(Summarize).ToArray(),
            };
        }

        internal static ComponentSummary Summarize(IGH_DocumentObject item)
        {
            var component = item as IGH_Component;
            return new ComponentSummary
            {
                InstanceId = item.InstanceGuid,
                Name = item.Name ?? "",
                NickName = item.NickName ?? "",
                ComponentGuid = item.ComponentGuid,
                PivotX = item.Attributes?.Pivot.X ?? 0,
                PivotY = item.Attributes?.Pivot.Y ?? 0,
                InputCount = component?.Params.Input.Count ?? 0,
                OutputCount = component?.Params.Output.Count ?? 0,
            };
        }

        /// <summary>
        /// 网格排布。**不做自动布线美化** —— 那需要图算法且结果因人而异;
        /// 这里只保证「不再互相重叠、按拓扑顺序成列」,足够让人和模型都读得懂画布。
        /// </summary>
        static LayoutResult Layout(GhOperationContext context, LayoutParameters parameters)
        {
            IGH_DocumentObject[] items = context.Document.Objects.ToArray();
            if (items.Length == 0)
            {
                return new LayoutResult { MovedCount = 0 };
            }

            int perColumn = parameters.PerColumn > 0
                ? parameters.PerColumn.Value
                : Math.Max(1, (int)Math.Ceiling(Math.Sqrt(items.Length)));
            double columnSpacing = parameters.ColumnSpacing ?? 160;
            double rowSpacing = parameters.RowSpacing ?? 90;

            for (int i = 0; i < items.Length; i++)
            {
                context.ThrowIfCancelled();
                IGH_Attributes attributes = items[i].Attributes;
                if (attributes == null) continue;

                attributes.Pivot = new PointF(
                    (float)((i / perColumn) * columnSpacing),
                    (float)((i % perColumn) * rowSpacing));
                attributes.ExpireLayout();
            }
            context.Document.DestroyAttributeCache();
            return new LayoutResult { MovedCount = items.Length };
        }

        static CapturePreviewResult Capture(GhOperationContext context, CapturePreviewParameters parameters)
        {
            AiMo.Host.Runtime.GhRuntimeIdentityPolicy.RequireUnique(context.Document.DocumentID,
                Instances.DocumentServer.ToArray().Select(d => d.DocumentID));
            if (!ReferenceEquals(Instances.ActiveCanvas?.Document, context.Document))
                throw new ArgumentException("The requested GH document is not the active preview. Use gh_prepare_preview on this document before gh_capture_preview; this read-only capture does not switch documents.");
            new Pipeline.GhRhinoDocumentSource().CaptureSessionTargetDocument(out var activeRhinoDocument);
            AiMo.Host.Runtime.GhPreviewPolicy.RequireActiveDocument(context.RhinoDocument.RuntimeSerialNumber, activeRhinoDocument?.RuntimeSerialNumber);
            int width = Clamp(parameters.Width ?? 0, 1600);
            int height = Clamp(parameters.Height ?? 0, 1200);

            // GH 的预览几何画在 Rhino 视口里,故截的是**会话目标 Rhino 文档**的活动视口。
            global::Rhino.Display.RhinoView view = context.RhinoDocument.Views.ActiveView
                ?? throw new InvalidOperationException("The target Rhino document has no active view.");
            // 与 Rhino 侧同一处修正:只给尺寸的重载可能把着色视图渲成线框(windows-test-host 2026-09-16)。
            var displayMode = view.ActiveViewport.DisplayMode
                ?? throw new InvalidOperationException("The captured viewport has no display mode.");
            using Bitmap bitmap = view.CaptureToBitmap(new Size(width, height), displayMode)
                ?? throw new InvalidOperationException("Capturing the Grasshopper preview failed.");
            // 判定失败不让截图失败:图照常返回,有效性记为 unknown(仍须读图)。
            bool? blank;
            try { blank = IsBlank(bitmap); }
            catch (Exception) { blank = null; }
            using var buffer = new MemoryStream();
            bitmap.Save(buffer, ImageFormat.Png);

            string encoded = Convert.ToBase64String(buffer.ToArray());
            if (encoded.Length > MaxImageBytes)
            {
                throw new InvalidOperationException(
                    $"The preview encodes to {encoded.Length} bytes, over the {MaxImageBytes} byte cap; ask for a smaller size.");
            }
            return new CapturePreviewResult
            {
                PngBase64 = encoded,
                Width = bitmap.Width,
                Height = bitmap.Height,
                Blank = blank,
                CaptureValidity = PreviewBlankness.Validity(blank),
                DetectorVersion = PreviewBlankness.DetectorVersion,
                Note = blank == true
                    ? $"The captured view of Rhino document '{context.RhinoDocument.Name}' shows only background: no Grasshopper preview was drawn there. This is an acquisition failure, not a design result; check BoundDocumentIsActive from gh_prepare_preview, or bake into the bound Rhino document and verify with capture_viewport."
                    : null,
            };
        }

        static bool IsBlank(Bitmap bitmap)
        {
            var area = new Rectangle(0, 0, bitmap.Width, bitmap.Height);
            BitmapData data = bitmap.LockBits(area, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try
            {
                var pixels = new byte[Math.Abs(data.Stride) * data.Height];
                System.Runtime.InteropServices.Marshal.Copy(data.Scan0, pixels, 0, pixels.Length);
                return PreviewBlankness.IsBlank(pixels, data.Width, data.Height, Math.Abs(data.Stride));
            }
            finally { bitmap.UnlockBits(data); }
        }

        static int Clamp(int requested, int defaultEdge)
        {
            int value = requested > 0 ? requested : defaultEdge;
            return value > MaxImageEdge ? MaxImageEdge : value < 1 ? 1 : value;
        }
    }
}
