// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Rhino.DocObjects;
using Rhino.Geometry;
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// 读取 Rhino 当前的选择状态。**只读 —— 一处都不改**。
    ///
    /// 单拎成一个文件是因为它是这次改动里最不适合在 Linux 上猜的一块:
    /// 子对象与 grip 的枚举语义只有真机能确认,抽出来才好单点验证、单点修。
    ///
    /// 三个概念在 Rhino 里是**分开的**,这里也分开报,不压成一个列表:
    /// 整对象选择、子对象选择(面/边/顶点)、控制点选择。
    /// </summary>
    static class RhinoSelectionReader
    {
        /// <summary>
        /// 一个对象上被选中的子对象。<see cref="ComponentType"/> 用**字符串不用枚举** ——
        /// 宿主的组件类型集合会随版本增长,封闭成枚举会让新类型在绑定期被拒。
        /// </summary>
        public sealed class SubObjectSelection
        {
            public Guid ObjectId { get; set; }
            public string ComponentType { get; set; } = "";
            public int ComponentIndex { get; set; }
        }

        /// <summary>
        /// 一个对象上被选中的控制点,**按父对象分组**。
        ///
        /// 不逐个展平成独立条目:网格与高阶曲面选中数千个控制点是常态,
        /// 展平后单次返回体轻易破万条,而调用方真正想知道的是「哪个对象的哪些点」。
        /// </summary>
        public sealed class GripSelection
        {
            public Guid ObjectId { get; set; }
            public int[] GripIndices { get; set; } = Array.Empty<int>();
            public Point3[] Positions { get; set; } = Array.Empty<Point3>();

            /// <summary>该对象一共有多少个控制点 —— 用来判断「选了多少 / 总共多少」。</summary>
            public int TotalGripCount { get; set; }
        }

        /// <summary>
        /// 被选中的整对象。<paramref name="includeLights"/> 与 <paramref name="includeGrips"/>
        /// 原样交给宿主,不替调用方做主。
        /// </summary>
        public static IReadOnlyList<RhinoObject> SelectedObjects(
            RhinoOperationContext context, bool includeLights, bool includeGrips) =>
            context.Document.Objects.GetSelectedObjects(includeLights, includeGrips).ToArray();

        /// <summary>
        /// 被选中的子对象。
        ///
        /// **必须扫全表,不能只看 <c>GetSelectedObjects</c>** —— 一个只选中了某个面的对象,
        /// 其整对象选择状态并不成立,于是它根本不在那份列表里。只看那份列表等于
        /// 「用户选了三个面,而我们报告什么都没选」。
        /// </summary>
        public static IReadOnlyList<SubObjectSelection> SelectedSubObjects(RhinoOperationContext context)
        {
            var result = new List<SubObjectSelection>();
            foreach (RhinoObject item in context.AllObjects())
            {
                context.ThrowIfCancelled();
                ComponentIndex[] components = item.GetSelectedSubObjects();
                if (components == null || components.Length == 0) continue;

                result.AddRange(components.Select(component => new SubObjectSelection
                {
                    ObjectId = item.Id,
                    ComponentType = component.ComponentIndexType.ToString(),
                    ComponentIndex = component.Index,
                }));
            }
            return result;
        }

        /// <summary>被选中的控制点,按父对象聚成一条。</summary>
        public static IReadOnlyList<GripSelection> SelectedGrips(RhinoOperationContext context)
        {
            var result = new List<GripSelection>();
            foreach (RhinoObject item in context.AllObjects())
            {
                context.ThrowIfCancelled();
                if (!item.GripsOn || !item.GripsSelected) continue;

                GripObject[] grips = item.GetGrips();
                if (grips == null || grips.Length == 0) continue;

                GripObject[] selected = grips.Where(g => g.IsSelected(checkSubObjects: false) != 0).ToArray();
                if (selected.Length == 0) continue;

                result.Add(new GripSelection
                {
                    ObjectId = item.Id,
                    TotalGripCount = grips.Length,
                    GripIndices = selected.Select(g => g.Index).ToArray(),
                    Positions = selected.Select(g => RhinoOperationSupport.FromPoint(g.CurrentLocation)).ToArray(),
                });
            }
            return result;
        }
    }
}
