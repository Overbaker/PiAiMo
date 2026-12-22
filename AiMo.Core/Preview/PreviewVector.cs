// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 向量箭头预览绘制。
// 评价: 实现简单可靠。
// 建议: 可支持箭头样式与长度缩放。
using Rhino.Display;
using Rhino.Geometry;
using System.Drawing;

namespace AiMo.Core.Preview
{
    public class PreviewVector : PreviewObject
    {
        readonly Line line;
        public PreviewVector(Vector3d vec, Point3d pt, Color color) : base(color)
        {
            line = new Line(pt, vec + pt);
            ClippingBox = line.BoundingBox;
        }

        public override void Draw(DisplayPipeline display)
        {
            display.DrawArrow(line, DrawColor);
        }
    }
}


