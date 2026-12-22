// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 平面预览绘制（轴线 + 填充）。
// 评价: 视觉表达明确。
// 建议: 可暴露尺寸/缩放参数以便自定义。
using Rhino.Display;
using Rhino.Geometry;
using System.Drawing;

namespace AiMo.Core.Preview
{
    public class PreviewPlane : PreviewObject
    {
        Plane plane;
        public PreviewPlane(Plane plane, Color color) : base(color)
        {
            this.plane = plane;

        }
        public override void Draw(DisplayPipeline display)
        {
            display.Viewport.GetWorldToScreenScale(plane.Origin, out double pixelsPerUnit);
            double scale = 20 / pixelsPerUnit;
            display.DrawLine(plane.Origin, plane.Origin + plane.XAxis * scale, Color.Red);
            display.DrawLine(plane.Origin, plane.Origin + plane.YAxis * scale, Color.Green);
            display.DrawLine(plane.Origin, plane.Origin + plane.ZAxis * scale, Color.Blue);
            scale *= 0.5;
            Hatch hatch = Hatch.Create(new PolylineCurve(new Point3d[] { plane.Origin, plane.PointAt(scale, 0), plane.PointAt(scale, scale), plane.PointAt(0, scale), plane.Origin }), 0, 0, 1, 0.1)[0];
            display.DrawHatch(hatch, DrawColor, DrawColor);
        }
    }
}


