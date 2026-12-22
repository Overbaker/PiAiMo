// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using AiMo.Common.Operations;
using AiMo.Grasshopper.Pipeline;
using AiMo.Host.Runtime;
using Grasshopper;
using Grasshopper.Kernel;
using Rhino.Geometry;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>Explicit view mutation; capture itself stays read-only.</summary>
    sealed class GhPreviewPreparationOperations : OperationGroup<GhOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.GhDocument;
        /// <summary>
        /// Camera preset (host-integration 9.5 / P8). A C# enum so the published schema carries <c>enum</c>; the lower-case
        /// member names keep the wire values of 1.0.0. Omitted means <see cref="oblique"/>.
        /// </summary>
        public enum PreviewView
        {
            oblique,
            front,
            current,
        }

        public sealed class Parameters
        {
            /// <summary>Optional (host-integration 9.1 / Q1); null (omitted) frames the preview, as 1.0.0 did.</summary>
            public bool? Fit { get; set; }
            /// <summary>Optional; omitted/false preserves definition-controlled visibility.</summary>
            public bool? ShowHidden { get; set; }
            /// <summary>Optional; null (omitted) is <see cref="PreviewView.oblique"/>.</summary>
            public PreviewView? View { get; set; }
        }
        public sealed class Result
        {
            public Guid DocumentId { get; set; }
            public bool Active { get; set; }
            public bool Framed { get; set; }
            public int PreviewObjectCount { get; set; }
            public int HiddenPreviewCount { get; set; }
            public string Note { get; set; } = "";
            /// <summary>真能画出来的预览对象数:可预览、未隐藏、未锁定、包围盒有效。</summary>
            public int? DrawablePreviewCount { get; set; }
            /// <summary>会话绑定的 Rhino 文档是否就是当前活动文档;不是时 GH 预览可能画在别处。</summary>
            public bool? BoundDocumentIsActive { get; set; }
        }
        protected override void Register()
        {
            Add<Parameters, Result>("gh_prepare_preview", "1.2.0", OperationMutability.Mutating, Prepare);
        }
        static Result Prepare(GhOperationContext context, Parameters parameters)
        {
            var document = context.Document;
            var documents = Instances.DocumentServer.ToArray();
            GhRuntimeIdentityPolicy.RequireUnique(document.DocumentID, documents.Select(d => d.DocumentID));
            var canvas = Instances.ActiveCanvas ?? throw new ArgumentException("Grasshopper editor canvas is unavailable.");
            var view = context.RhinoDocument.Views.ActiveView ?? throw new ArgumentException("The bound Rhino document has no active view.");
            context.ThrowIfCancelled();
            // The setter may solve and update DocumentServer; never hold its live enumerator.
            if (!ReferenceEquals(canvas.Document, document)) canvas.Document = document;
            GhDocumentActivation.EnableForSolving(document);
            document.PreviewMode = GH_PreviewMode.Shaded;
            document.PreviewFilter = GH_PreviewFilter.None;
            var preview = document.Objects.OfType<IGH_PreviewObject>().ToArray();
            var bounds = BoundingBox.Empty;
            int drawable = 0, hidden = 0;
            foreach (var item in preview)
            {
                context.ThrowIfCancelled();
                item.Hidden = GhPreviewPolicy.HiddenAfterPreparation(item.Hidden, item.IsPreviewCapable, parameters.ShowHidden);
                if (item.IsPreviewCapable && item.Hidden) hidden++;
                if (!GhPreviewPolicy.CanFrame(item.IsPreviewCapable, item.Hidden, item is IGH_ActiveObject active && active.Locked)
                    || !item.ClippingBox.IsValid) continue;
                bounds.Union(item.ClippingBox);
                drawable++;
            }
            // 2026-09-23 run 1580d00f:这里报 Framed=true,两次截图却是空视口。截的是会话绑定文档的
            // 活动视口,而 GH 的预览画进的是**活动** Rhino 文档;两者不同就会截到空图。读活动文档只能
            // 经 CaptureSessionTargetDocument(TargetIsolationGuardTests 的约束)。
            new GhRhinoDocumentSource().CaptureSessionTargetDocument(out var activeDocument);
            bool boundIsActive = activeDocument?.RuntimeSerialNumber == context.RhinoDocument.RuntimeSerialNumber;
            var warnings = new System.Collections.Generic.List<string>();
            if (!boundIsActive)
                warnings.Add($"The bound Rhino document '{context.RhinoDocument.Name}' is not the active Rhino document ('{activeDocument?.Name ?? "none"}'); Grasshopper draws its preview into the active document, so this capture can come back empty. Activate the bound document, or bake into it and verify with the Rhino capture.");
            if (bounds.IsValid && drawable == 0)
                warnings.Add("Every previewable object is locked; locked components draw nothing.");
            if (bounds.IsValid && Math.Max(bounds.Min.DistanceTo(Point3d.Origin), bounds.Max.DistanceTo(Point3d.Origin)) > 1e6)
                warnings.Add($"The preview lies {bounds.Center.DistanceTo(Point3d.Origin):0} model units from the origin; display precision and clipping degrade that far out.");
            bool framed = false;
            if ((parameters.Fit ?? true) && bounds.IsValid)
            {
                PreviewView preset = parameters.View ?? PreviewView.oblique;
                if (preset != PreviewView.current)
                {
                    var direction = preset == PreviewView.front ? new Vector3d(0, 1, 0) : new Vector3d(-1, 2, -0.35);
                    view.ActiveViewport.SetCameraDirection(direction, true);
                    view.ActiveViewport.CameraUp = Vector3d.ZAxis;
                }
                bounds.Inflate(Math.Max(bounds.Diagonal.Length * 0.05, 0.001));
                framed = view.ActiveViewport.ZoomBoundingBox(bounds);
            }
            view.Redraw(); canvas.Refresh();
            string note = hidden > 0 && hidden == preview.Count(p => p.IsPreviewCapable) ? "No visible preview; all previewable objects are hidden by the definition." : bounds.IsValid ? "Capture and visually inspect the prepared document; framing alone is not acceptance." : "No valid preview bounds; solve the authorized document and prepare again.";
            return new Result { DocumentId = document.DocumentID, Active = ReferenceEquals(canvas.Document, document),
                Framed = framed, PreviewObjectCount = preview.Length, HiddenPreviewCount = hidden, DrawablePreviewCount = drawable, BoundDocumentIsActive = boundIsActive,
                Note = string.Join(" ", new[] { note }.Concat(warnings)) };
        }
    }
}
