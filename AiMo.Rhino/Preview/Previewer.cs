// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: Rhino 预览显示核心（DisplayConduit + overlay）。
// 评价: 预览类型覆盖广，显示效果统一。
// 建议: 可增加线程安全保护与对象上限控制。
using Rhino;
using Rhino.Display;
using Rhino.DocObjects;
using Rhino.Geometry;
using System.Collections.Generic;
using System.Drawing;
using AiMo.Core.Preview;
using AiMo.Core.ScriptInstance;

namespace AiMo.Rhino.Preview
{
    class Previewer : DisplayConduit
    {
        readonly MouseClick mouseClick;
        public Previewer()
        {
            mouseClick = new MouseClick(this);
        }
        BoundingBox ClippingBox = BoundingBox.Empty;

        /// <summary>
        /// 本 run 的目标文档(task 8.1c5)。DisplayConduit 是**全局**的:不按文档过滤,预览几何和 overlay
        /// 就会画进用户另一个文档的视口里 —— 只在首次重绘时限制目标是不够的,绘制回调本身必须过滤。
        /// </summary>
        RhinoDoc TargetDocument { get; set; }

        internal void SetTargetDocument(RhinoDoc document)
        {
            // 换目标即清预览:上一个文档的预览几何不该跟着漂到新文档上。
            bool targetChanged = TargetDocument != null
                && document != null
                && TargetDocument.RuntimeSerialNumber != document.RuntimeSerialNumber;
            if (targetChanged)
            {
                Clear();
            }
            TargetDocument = document;
        }

        /// <summary>重绘目标文档;目标未知即什么都不做(绝不回落到活动文档)。</summary>
        internal void RedrawTarget()
        {
            TargetDocument?.Views.Redraw();
        }

        /// <summary>该视图是否属于本 run 的目标文档;来源不可判定时一律否(宁可不画,也不画到别人文档上)。</summary>
        internal bool IsTargetDocument(RhinoDoc document)
        {
            RhinoDoc target = TargetDocument;
            return target != null && document != null
                && document.RuntimeSerialNumber == target.RuntimeSerialNumber;
        }
        public void Clear()
        {
            previewObjects.Clear();
            ClippingBox = BoundingBox.Empty;
        }
        public void ClosePreview()
        {
            Clear();
            Enabled = false;
            mouseClick.Enabled = false;
            RedrawTarget();
        }

        public void EnableDraw()
        {
            Enabled = true;
            mouseClick.Enabled = true;
        }

        public static Color DefaultColor = Color.FromArgb(150, 2, 45, 80);

        readonly List<PreviewObject> previewObjects = new List<PreviewObject>();

        public bool IsEmpty => previewObjects.Count == 0;
        protected override void PostDrawObjects(DrawEventArgs e)
        {
            if (!IsTargetDocument(e?.RhinoDoc))
            {
                return;
            }
            foreach (PreviewObject previewObject in previewObjects)
            {
try
                {
                    if (previewObject != null && previewObject.Enable)
                    {
                        previewObject.Draw(e.Display);
                    }
                }
                catch
                {
                }
            }
        }

        const float buttonWidth = 140;
        const float buttonHeight = 35;
        public RectangleF PreviewRec { get; private set; } = RectangleF.Empty;

        static readonly Color fillColor = Color.FromArgb(0, 35, 67);
        static readonly Color edgeColor = Color.FromArgb(5, 60, 99);
        protected override void DrawOverlay(DrawEventArgs e)
        {
            if (!IsTargetDocument(e?.RhinoDoc))
            {
                return;
            }
            if ((!IsEmpty) && e.Viewport.Id == e.RhinoDoc.Views.ActiveView.ActiveViewportID)
            {
                PreviewRec = new RectangleF(e.Viewport.Bounds.Width - (buttonWidth + buttonHeight * 0.2f), (buttonHeight * 0.2f), buttonWidth, buttonHeight);
                PointF PreviewRecCenter = new PointF(PreviewRec.X + PreviewRec.Width / 2, PreviewRec.Y + PreviewRec.Height / 2);
                e.Display.Draw2dText("Preview Off", Color.White, new Point2d(PreviewRecCenter.X, PreviewRecCenter.Y), true, 16, "Arial Black");
                e.Display.DrawRoundedRectangle(PreviewRecCenter, PreviewRec.Width, PreviewRec.Height, 5, edgeColor, 4, fillColor);
            }
        }
        protected override void CalculateBoundingBox(CalculateBoundingBoxEventArgs e)
        {
            // 不过滤的话,别的文档做 zoom-extents 会把本 run 的预览包围盒算进去。
            if (!IsTargetDocument(e?.RhinoDoc))
            {
                return;
            }
            e.IncludeBoundingBox(ClippingBox);
        }

        public void Preview(Vector3d vector3d, Point3d from, Color color)
        {
            PreviewObject previewObject = PreviewFactory.CreateVector(vector3d, from, color);
            if (previewObject != null)
            {
                previewObjects.Add(previewObject);
                ClippingBox.Union(previewObject.ClippingBox);
            }
        }
        public void Preview(object geo, Color color)
        {
            PreviewObject previewObject = PreviewFactory.Create(geo, color);
            if (previewObject != null)
            {
                previewObjects.Add(previewObject);
                ClippingBox.Union(previewObject.ClippingBox);
            }
        }


    }
}



