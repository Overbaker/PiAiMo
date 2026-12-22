// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 类几何对象预览实现（Mesh/Brep/Curve 等）。
// 评价: 预览类型覆盖全面。
// 建议: 可统一网格参数，便于性能调优。
using Rhino.Display;
using Rhino.DocObjects;
using Rhino.Geometry;
using System;
using System.Drawing;

namespace AiMo.Core.Preview
{
    public class PreviewGeometryBase : PreviewObject
    {
        public override bool DrawsInShadedPass => true;

        readonly Mesh[] previewMesh;
        readonly DisplayMaterial material;
        readonly bool m_DrawMeshVerticesColor = false;
        public PreviewGeometryBase(GeometryBase geo, Color color) : base(color)
        {
            material = new DisplayMaterial(color, 1 - color.A / 255.0);
            switch (geo)
            {
                case Mesh mesh:
                    previewMesh = new Mesh[] { mesh.DuplicateMesh() };
                    m_DrawMeshVerticesColor = mesh.VertexColors.Count > 0;
                    break;
                case Extrusion extrusion:
                    previewMesh = Mesh.CreateFromBrep(extrusion.ToBrep(), MeshingParameters.FastRenderMesh);
                    break;
                case Brep brep:
                    previewMesh = Mesh.CreateFromBrep(brep, MeshingParameters.FastRenderMesh);
                    break;
                case Surface surface:
                    previewMesh = new Mesh[] { Mesh.CreateFromSurface(surface, MeshingParameters.FastRenderMesh) };
                    break;
                default:
                    previewMesh = Array.Empty<Mesh>();
                    break;
            }
            if (previewMesh != null)
            {
                foreach (Mesh mesh in previewMesh)
                {
                    if (mesh.FaceNormals.Count == 0 || mesh.Normals.Count == 0)
                    {
                        mesh.RebuildNormals();
                        mesh.FaceNormals.ComputeFaceNormals();
                    }
                }
            }
            ClippingBox = geo.GetBoundingBox(false);
        }
        public override void Draw(DisplayPipeline display)
        {
            if (m_DrawMeshVerticesColor)
            {
                foreach (Mesh mesh in previewMesh)
                {
                    display.DrawMeshFalseColors(mesh);
                }
            }
            else
            {
                foreach (Mesh mesh in previewMesh)
                {
                    display.DrawMeshShaded(mesh, material);
                }
            }

        }
    }

    public class PreviewAnnotationBase : PreviewObject
    {
        readonly AnnotationBase annotationBase;
        public PreviewAnnotationBase(AnnotationBase annotationBase, Color color) : base(color)
        {
            this.annotationBase = annotationBase.Duplicate() as AnnotationBase;

            ClippingBox = annotationBase.GetBoundingBox(false);
        }
        public override void Draw(DisplayPipeline display)
        {
            display.DrawAnnotation(annotationBase, DrawColor);
        }
    }


    public class PreviewRhinoObject : PreviewObject
    {
        public override bool DrawsInShadedPass => true;

        readonly RhinoObject rhinoObject;
        public PreviewRhinoObject(RhinoObject rhinoObject, Color color) : base(color)
        {
            this.rhinoObject = rhinoObject;
            ClippingBox = rhinoObject.Geometry.GetBoundingBox(false);
        }
        public override void Draw(DisplayPipeline display)
        {
            display.DrawObject(rhinoObject);
        }
    }


    public class PreviewTextDot : PreviewObject
    {
        readonly TextDot textDot;
        public PreviewTextDot(TextDot text, Color color) : base(color)
        {
            textDot = text.Duplicate() as TextDot;
            ClippingBox = text.GetBoundingBox(false);
        }
        public override void Draw(DisplayPipeline display)
        {
            display.Draw2dText(textDot.Text, DrawColor, textDot.Point, true, textDot.FontHeight, textDot.FontFace);
        }
    }


    public class PreviewHatch : PreviewObject
    {
        readonly Hatch geo;
        public PreviewHatch(Hatch geo, Color color) : base(color)
        {
            this.geo = geo.Duplicate() as Hatch;
            ClippingBox = geo.GetBoundingBox(false);
        }
        public override void Draw(DisplayPipeline display)
        {
            display.DrawHatch(geo, DrawColor, DrawColor);
        }
    }

    public class PreviewText3d : PreviewObject
    {
        readonly Text3d text3d;
        public PreviewText3d(Text3d text3d, Color color) : base(color)
        {
            this.text3d = text3d;
            ClippingBox = text3d.BoundingBox;
        }
        public override void Draw(DisplayPipeline display)
        {
            display.Draw3dText(text3d, DrawColor);
        }
    }

    public class PreviewCurve : PreviewObject
    {
        readonly Curve geo;
        public PreviewCurve(Curve geo, Color color) : base(color)
        {
            this.geo = geo.DuplicateCurve();
            ClippingBox = geo.GetBoundingBox(false);
        }
        public override void Draw(DisplayPipeline display)
        {
            display.DrawCurve(geo, DrawColor);
        }
    }
    public class DrawPolyline : PreviewObject
    {
        readonly Polyline geo;
        public DrawPolyline(Polyline geo, Color color) : base(color)
        {
            this.geo = geo.Duplicate();
            ClippingBox = geo.BoundingBox;
        }
        public override void Draw(DisplayPipeline display)
        {
            display.DrawPolyline(geo, DrawColor);
        }
    }
}


