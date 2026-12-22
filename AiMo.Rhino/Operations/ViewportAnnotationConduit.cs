// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using Rhino.Display;
using Rhino.DocObjects;
using Rhino.Geometry;
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// 截图时的临时标注。**一个字节都不写进文档** —— 画在显示管线上,截完即销毁。
    ///
    /// 竞品的做法是建一个 `_Annotations` 图层、往每个对象的包围盒角点放 TextDot、截完删掉 TextDot ——
    /// 但**图层留下了**,而且那一串增删全进了用户的 undo 栈。为了截一张图在别人文档里留下残留,
    /// 是把工具的实现细节变成用户要收拾的东西。
    ///
    /// 标签用**短 id + 名称**:名称可以重复,单靠它定位不到对象;短 id 才是能拿去调 API 的那个。
    /// </summary>
    sealed class ViewportAnnotationConduit : DisplayConduit, IDisposable
    {
        readonly (Point3d Anchor, string Label)[] labels;
        readonly BoundingBox bounds;

        public ViewportAnnotationConduit(IReadOnlyList<RhinoObject> items)
        {
            var collected = new List<(Point3d, string)>();
            BoundingBox union = BoundingBox.Empty;

            foreach (RhinoObject item in items)
            {
                BoundingBox box = item.Geometry?.GetBoundingBox(accurate: true) ?? BoundingBox.Empty;
                if (!box.IsValid) continue;
                union.Union(box);

                string name = item.Attributes.Name ?? "";
                string shortId = item.Id.ToString("N").Substring(0, 8);
                collected.Add((box.Center, name.Length > 0 ? shortId + " " + name : shortId));
            }

            labels = collected.ToArray();
            bounds = union;
            Enabled = true;
        }

        /// <summary>标注本身也要参与取景,否则 zoom 到边缘的标签会被裁掉。</summary>
        protected override void CalculateBoundingBox(CalculateBoundingBoxEventArgs e)
        {
            if (bounds.IsValid) e.IncludeBoundingBox(bounds);
        }

        /// <summary>画在最上层:标注被几何挡住就失去了意义。</summary>
        protected override void DrawForeground(DrawEventArgs e)
        {
            foreach ((Point3d anchor, string label) in labels)
            {
                e.Display.DrawDot(anchor, label, Color.FromArgb(30, 30, 30), Color.White);
            }
        }

        public BoundingBox Bounds => bounds;

        public void Dispose() => Enabled = false;
    }
}
