// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Collections.Generic;

namespace AiMo.Common.Canvas
{
    /// <summary>
    /// 会话按需建工作组件时的落点。**不依赖画布上已有任何 AiMo 对象**：
    /// 旧实现把新组件放在「锚点」（多半是自动插入的系统状态电池）旁边，状态电池退役后锚点不复存在。
    /// 用 float 四元组而不是 <c>System.Drawing.RectangleF</c>，是为了让 net48 目标不必额外引 System.Drawing。
    /// </summary>
    public static class ComponentPlacement
    {
        /// <summary>空画布上的默认落点。</summary>
        public const float DefaultX = 120f;
        public const float DefaultY = 120f;

        /// <summary>新组件与既有内容之间留的水平间距。</summary>
        public const float Gap = 60f;

        /// <summary>
        /// 放在全部既有对象包围盒的**右侧**、与包围盒顶对齐；空画布放默认位。
        /// 右侧而不是下方：GH 的数据流从左到右，新脚本节点多半要接既有内容的输出。
        /// </summary>
        public static (float X, float Y) NextFreeSlot(IEnumerable<(float Left, float Top, float Right, float Bottom)> existingBounds)
        {
            bool any = false;
            float minTop = 0f, maxRight = 0f;
            if (existingBounds != null)
            {
                foreach ((float left, float top, float right, float bottom) in existingBounds)
                {
                    if (!any)
                    {
                        minTop = top;
                        maxRight = right;
                        any = true;
                        continue;
                    }
                    if (top < minTop) minTop = top;
                    if (right > maxRight) maxRight = right;
                }
            }

            return any ? (maxRight + Gap, minTop) : (DefaultX, DefaultY);
        }
    }
}
