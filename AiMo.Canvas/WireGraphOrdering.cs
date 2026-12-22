// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;

namespace AiMo.Common.Canvas
{
    /// <summary>
    /// 采集遍历顺序属于实现细节；在契约边界统一排序，才能让同一画布跨运行与跨采集源得到逐字节稳定的结果。
    /// </summary>
    public static class WireGraphOrdering
    {
        public static WireGraphResult Apply(WireGraphResult result)
        {
            if (result == null) throw new ArgumentNullException(nameof(result));
            if (result.Objects == null) throw new ArgumentException("Objects must not be null.", nameof(result));
            if (result.Wires == null) throw new ArgumentException("Wires must not be null.", nameof(result));
            if (result.UnavailableFields == null) throw new ArgumentException("UnavailableFields must not be null.", nameof(result));

            UnavailableFieldPath.Validate(result.UnavailableFields);
            Array.Sort(result.Objects, CompareObjects);
            SortWires(result.Wires);
            result.UnavailableFields = SortedDistinct(result.UnavailableFields);
            return result;
        }

        /// <summary>
        /// 去重不只是为了整洁。词汇表是闭集,但**重复项没有上限** —— 不去重的话，
        /// 一份标量字段就能被撑到任意大，于是"结果只剩标量仍超预算"这条本该不可能的路径变得可达，
        /// 而预算策略是「省略 + 精确计数，不失败」，那条路径上没有东西可省。
        /// 去重之后标量段由构造有界，该路径回落为真正的不可能守卫。
        /// </summary>
        static string[] SortedDistinct(string[] values)
        {
            if (values.Length <= 1) return values;

            var seen = new SortedSet<string>(StringComparer.Ordinal);
            foreach (string value in values) seen.Add(value);

            var sorted = new string[seen.Count];
            seen.CopyTo(sorted);
            return sorted;
        }

        static int CompareObjects(WireObject left, WireObject right)
        {
            if (left == null) throw new ArgumentException("Object entries must not be null.");
            if (right == null) throw new ArgumentException("Object entries must not be null.");
            return StringComparer.Ordinal.Compare(left.Id.ToString("D"), right.Id.ToString("D"));
        }

        internal static void SortWires(Wire[] wires)
        {
            Array.Sort(wires, CompareWires);
        }

        static int CompareWires(Wire left, Wire right)
        {
            if (left == null || right == null) throw new ArgumentException("Wire entries must not be null.");
            if (left.From == null || left.To == null || right.From == null || right.To == null)
            {
                throw new ArgumentException("Wire endpoints must not be null.");
            }

            int compared = StringComparer.Ordinal.Compare(
                left.From.ObjectId.ToString("D"), right.From.ObjectId.ToString("D"));
            if (compared != 0) return compared;

            compared = StringComparer.Ordinal.Compare(left.From.PortName ?? "", right.From.PortName ?? "");
            if (compared != 0) return compared;

            compared = StringComparer.Ordinal.Compare(
                left.To.ObjectId.ToString("D"), right.To.ObjectId.ToString("D"));
            if (compared != 0) return compared;

            return StringComparer.Ordinal.Compare(left.To.PortName ?? "", right.To.PortName ?? "");
        }
    }
}
