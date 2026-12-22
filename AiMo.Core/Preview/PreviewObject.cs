// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 预览对象基类，定义绘制与裁剪盒。
// 评价: 结构简洁，便于扩展新类型。
// 建议: 可考虑暴露 Enable 的状态切换方法。
using Rhino.Display;
using Rhino.Geometry;
using System.Drawing;

namespace AiMo.Core.Preview
{
    public abstract class PreviewObject
    {
        public bool Enable { get; private set; } = true;

        public Color DrawColor { get; set; }

        public BoundingBox ClippingBox { get; protected set; }

        public PreviewObject(Color drawColor)
        {
            DrawColor = drawColor;
        }

        /// <summary>
        /// 该对象是否属于**着色趟**。
        ///
        /// Grasshopper 的预览管线分两趟（<c>DrawViewportMeshes</c> / <c>DrawViewportWires</c>），
        /// 所以它必须知道每个预览对象该进哪一趟；Rhino 的 <c>DisplayConduit</c> 只有一趟
        /// （<c>PostDrawObjects</c>），因此 Rhino 侧忽略本属性。
        ///
        /// 把这条知识放在**类型自己身上**而不是宿主的分派代码里：否则两个宿主各写一份
        /// "哪些类型算 mesh"，新增预览类型时漏改一侧，症状是那个类型在 GH 里画不出来、也不报错。
        /// </summary>
        public virtual bool DrawsInShadedPass => false;

        public abstract void Draw(DisplayPipeline display);
    }
}


