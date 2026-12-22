// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: Link 选择注册接口，关联 Rhino 对象到脚本。
// 评价: LinkType 覆盖全面，使用一致。
// 建议: 可考虑合并重复逻辑与空值保护。
using AiMo.Rhino.ScriptInstance.LinkSelect;
using Rhino.DocObjects;
using Rhino.Geometry;
using AiMo.Core.Preview;
using AiMo.Core.ScriptInstance;

namespace AiMoCore
{
    partial class CSharpScriptInstance
    {
        public bool Link(out RhinoObject rhinoObject)
        {
            rhinoObject = null;
            bool re = SelLinker.RegisterItem(LinkType.RhinoObject, out LinkedOneItem link);
            if (re) rhinoObject = link.ResultRhinoObj;
            return re;
        }
        public bool Link(out RhinoObject[] rhinoObjects)
        {
            rhinoObjects = null;
            bool re = SelLinker.RegisterItem(LinkType.RhinoObject, out LinkedMultipleItem link);
            if (re) rhinoObjects = link.ResultRhinoObjs;
            return re;
        }
        public bool Link(out InstanceObject instanceObject)
        {
            instanceObject = null;
            bool re = SelLinker.RegisterItem(LinkType.InstanceObject, out LinkedOneItem link);
            if (re) instanceObject = link.ResultInstanceObj;
            return re;
        }
        public bool Link(out InstanceObject[] instanceObjects)
        {
            instanceObjects = null;
            bool re = SelLinker.RegisterItem(LinkType.InstanceObject, out LinkedMultipleItem link);
            if (re) instanceObjects = link.ResultInstanceObjs;
            return re;
        }
        public bool Link(out Point3d point)
        {
            point = Point3d.Unset;
            bool re = SelLinker.RegisterItem(LinkType.Point3d, out LinkedOneItem link);
            if (re) point = link.ResultPoint;
            return re;
        }
        public bool Link(out Point3d[] points)
        {
            points = null;
            bool re = SelLinker.RegisterItem(LinkType.Point3d, out LinkedMultipleItem link);
            if (re) points = link.ResultPoints;
            return re;
        }
        public bool Link(out Polyline polyline)
        {
            polyline = null;
            bool re = SelLinker.RegisterItem(LinkType.Polyline, out LinkedOneItem link);
            if (re) polyline = link.ResultPolyline;
            return re;
        }
        public bool Link(out Polyline[] polylines)
        {
            polylines = null;
            bool re = SelLinker.RegisterItem(LinkType.Polyline, out LinkedMultipleItem link);
            if (re) polylines = link.ResultPolylines;
            return re;
        }
        public bool Link(out Circle circle)
        {
            circle = Circle.Unset;
            bool re = SelLinker.RegisterItem(LinkType.Circle, out LinkedOneItem link);
            if (re) circle = link.ResultCircle;
            return re;
        }
        public bool Link(out Circle[] circles)
        {
            circles = null;
            bool re = SelLinker.RegisterItem(LinkType.Circle, out LinkedMultipleItem link);
            if (re) circles = link.ResultCircles;
            return re;
        }
        public bool Link(out Line line)
        {
            line = Line.Unset;
            bool re = SelLinker.RegisterItem(LinkType.Line, out LinkedOneItem link);
            if (re) line = link.ResultLine;
            return re;
        }
        public bool Link(out Line[] lines)
        {
            lines = null;
            bool re = SelLinker.RegisterItem(LinkType.Line, out LinkedMultipleItem link);
            if (re) lines = link.ResultLines;
            return re;
        }
        public bool Link(out Curve curve)
        {
            curve = null;
            bool re = SelLinker.RegisterItem(LinkType.Curve, out LinkedOneItem link);
            if (re) curve = link.ResultCurve;
            return re;
        }
        public bool Link(out Curve[] curves)
        {
            curves = null;
            bool re = SelLinker.RegisterItem(LinkType.Curve, out LinkedMultipleItem link);
            if (re) curves = link.ResultCurves;
            return re;
        }
        public bool Link(out Mesh mesh)
        {
            mesh = null;
            bool re = SelLinker.RegisterItem(LinkType.Mesh, out LinkedOneItem link);
            if (re) mesh = link.ResultMesh;
            return re;
        }
        public bool Link(out Mesh[] meshes)
        {
            meshes = null;
            bool re = SelLinker.RegisterItem(LinkType.Mesh, out LinkedMultipleItem link);
            if (re) meshes = link.ResultMeshes;
            return re;
        }
        public bool Link(out Brep brep)
        {
            brep = null;
            bool re = SelLinker.RegisterItem(LinkType.Brep, out LinkedOneItem link);
            if (re) brep = link.ResultBrep;
            return re;
        }
        public bool Link(out Brep[] breps)
        {
            breps = null;
            bool re = SelLinker.RegisterItem(LinkType.Brep, out LinkedMultipleItem link);
            if (re) breps = link.ResultBreps;
            return re;
        }
        public bool Link(out Extrusion extrusion)
        {
            extrusion = null;
            bool re = SelLinker.RegisterItem(LinkType.Extrusion, out LinkedOneItem link);
            if (re) extrusion = link.ResultExtrusion;
            return re;
        }
        public bool Link(out Extrusion[] extrusions)
        {
            extrusions = null;
            bool re = SelLinker.RegisterItem(LinkType.Extrusion, out LinkedMultipleItem link);
            if (re) extrusions = link.ResultExtrusions;
            return re;
        }
        public bool Link(out Surface surface)
        {
            surface = null;
            bool re = SelLinker.RegisterItem(LinkType.Surface, out LinkedOneItem link);
            if (re) surface = link.ResultSurface;
            return re;
        }
        public bool Link(out Surface[] surfaces)
        {
            surfaces = null;
            bool re = SelLinker.RegisterItem(LinkType.Surface, out LinkedMultipleItem link);
            if (re) surfaces = link.ResultSurfaces;
            return re;
        }
    }
}



