// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Drawing;
using Rhino.Display;
using Rhino.DocObjects;
using Rhino.Geometry;

namespace AiMo.Core.Preview
{
    /// <summary>
    /// 由任意几何产出对应的 <see cref="PreviewObject"/>。不支持的类型返回 <c>null</c>。
    ///
    /// 这段类型分派先前在两个宿主的 <c>Previewer</c> 里各有一份，**逐分支一致**，
    /// 差别只在"产出之后放进哪个列表"—— 而那才是宿主真正不同的地方
    /// （GH 的预览管线分两趟，Rhino 的 <c>DisplayConduit</c> 只有一趟）。
    /// 收成一份之后，新增一种可预览几何只需改这里，不会出现"Rhino 认得、GH 不认得"。
    ///
    /// **无效几何不产出**：`IsValid` 为假时返回 <c>null</c>，与两侧原实现逐字一致 ——
    /// 静默跳过而不是抛，因为脚本可能批量塞入一堆几何，一个无效的不该让整次预览失败。
    /// </summary>
    public static class PreviewFactory
    {
        public static readonly Color DefaultColor = Color.FromArgb(150, 2, 45, 80);

        public static PreviewObject Create(object geo, Color color)
        {
            switch (geo)
            {
                case Point3d pt:
                    return pt.IsValid ? new PreviewPoint(pt, color) : null;
                case Point3f ptf:
                    return ptf.IsValid ? new PreviewPoint(new Point3d(ptf), color) : null;
                case PointCloud cloud:
                    return cloud.IsValid ? new PreviewPointCloud(cloud, color) : null;
                case Line line:
                    return line.IsValid ? new PreviewStructGeos(line, color) : null;
                case Box box:
                    return box.IsValid ? new PreviewBox(box, color) : null;
                case BoundingBox bbox:
                    return bbox.IsValid ? new PreviewBox(new Box(bbox), color) : null;
                case Circle circle:
                    return circle.IsValid ? new PreviewCircle(circle, color) : null;
                case Arc arc:
                    return arc.IsValid ? new PreviewArc(arc, color) : null;
                case Ellipse ellipse:
                    return ellipse.IsValid ? new PreviewCurve(ellipse.ToNurbsCurve(), color) : null;
                case Cone cone:
                    return cone.IsValid ? new PreviewCone(cone, color) : null;
                case Rectangle3d rectangle:
                    return rectangle.IsValid ? new DrawPolyline(rectangle.ToPolyline(), color) : null;
                case Polyline polyline:
                    return polyline.IsValid && polyline.Count > 1 ? new DrawPolyline(polyline, color) : null;
                case Cylinder cylinder:
                    return cylinder.IsValid ? new DrawCylinder(cylinder, color) : null;
                case Plane plane:
                    return plane.IsValid ? new PreviewPlane(plane, color) : null;
                case Sphere sphere:
                    return sphere.IsValid ? new DrawSphere(sphere, color) : null;
                case AnnotationBase annotationBase:
                    return new PreviewAnnotationBase(annotationBase, color);
                case Hatch hatch:
                    return new PreviewHatch(hatch, color);
                case TextDot textDot:
                    return new PreviewTextDot(textDot, color);
                case Curve curve:
                    return new PreviewCurve(curve, color);
                case Text3d text3d:
                    return new PreviewText3d(text3d, color);
                case GeometryBase geometry:
                    return new PreviewGeometryBase(geometry, color);
                case RhinoObject rhinoObject:
                    return new PreviewRhinoObject(rhinoObject, color);
            }
            return null;
        }

        /// <summary>向量预览。零向量与无效端点不产出。</summary>
        public static PreviewObject CreateVector(Vector3d vector, Point3d from, Color color) =>
            from.IsValid && vector.IsValid && !vector.IsZero
                ? new PreviewVector(vector, from, color)
                : null;
    }
}
