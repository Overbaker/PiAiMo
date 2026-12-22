// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 自定义选择器，过滤 TextEntity 注释。
// 评价: 过滤条件明确，避免无效对象。
// 建议: 可考虑支持 TextDot 等其他文字类型。
using Rhino.DocObjects;
using Rhino.Geometry;
using Rhino.Input.Custom;

namespace AiMo.Rhino.ScriptInstance.CustomGetter
{
    class GetTextEntityObject : GetObject
    {
        public override bool CustomGeometryFilter(RhinoObject rhObject, GeometryBase geometry, ComponentIndex componentIndex)
        {
            return geometry.ObjectType == ObjectType.Annotation && geometry is TextEntity text && text.IsValid;
        }
    }
}




