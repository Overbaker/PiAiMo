// 文件概述: 自定义选择器，过滤直线 Curve。
// 评价: 过滤逻辑简洁明确。
// 建议: 可增加对空几何与异常的保护。
using Rhino.DocObjects;
using Rhino.Geometry;
using Rhino.Input.Custom;

namespace AiMo.Rhino.ScriptInstance.CustomGetter
{
    class GetLineObject : GetObject
    {
        public override bool CustomGeometryFilter(RhinoObject rhObject, GeometryBase geometry, ComponentIndex componentIndex)
        {
            return geometry.ObjectType == ObjectType.Curve && geometry is Curve crv && crv.IsLinear();
        }
    }
}




