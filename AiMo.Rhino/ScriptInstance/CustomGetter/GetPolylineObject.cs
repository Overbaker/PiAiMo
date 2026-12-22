// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 自定义选择器，过滤 Polyline 曲线。
// 评价: 逻辑直接，执行成本低。
// 建议: 可考虑允许近似多段线的曲线。
using Rhino.DocObjects;
using Rhino.Geometry;
using Rhino.Input.Custom;

namespace AiMo.Rhino.ScriptInstance.CustomGetter
{
    class GetPolylineObject : GetObject
    {
        public override bool CustomGeometryFilter(RhinoObject rhObject, GeometryBase geometry, ComponentIndex componentIndex)
        {
            return geometry.ObjectType == ObjectType.Curve && geometry is Curve crv && crv.TryGetPolyline(out _);
        }
    }
}




