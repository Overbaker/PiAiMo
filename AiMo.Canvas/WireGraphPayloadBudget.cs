// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Text;
using AiMo.Common.Transport;

namespace AiMo.Common.Canvas
{
    /// <summary>
    /// 线图结果的尺寸围栏。预算只量结果本身的 JSON，给外层信封留出余量；超限时保留精确总数，绝不静默丢项。
    /// </summary>
    public static class WireGraphPayloadBudget
    {
        public const int MaxBytes = 2 * 1024 * 1024;

        /// <summary>
        /// 就地规范并压到预算内。先裁连线、再裁对象；对象一旦省略，同时清掉指向已省略对象的连线，避免返回悬空端点。
        /// </summary>
        public static WireGraphResult Clamp(WireGraphResult result)
        {
            if (result == null) throw new ArgumentNullException(nameof(result));

            WireGraphOrdering.Apply(result);

            // 闭合性必须**先于任何测量与任何 return** 强制一次:否则输入自带的悬空线
            // 会走两条 early return 原样漏出去(结果没超预算时尤其容易漏),且会被算进预算。
            RemoveDanglingWires(result);

            int totalObjectCount = Math.Max(result.TotalObjectCount, result.Objects.Length);
            int totalWireCount = Math.Max(result.TotalWireCount, result.Wires.Length);
            bool wasTruncated = result.Truncated
                || totalObjectCount > result.Objects.Length
                || totalWireCount > result.Wires.Length;

            result.TotalObjectCount = totalObjectCount;
            result.TotalWireCount = totalWireCount;
            result.Truncated = wasTruncated;

            if (MeasureUtf8Bytes(result) <= MaxBytes) return result;

            result.Truncated = true;

            Wire[] allWires = result.Wires;
            if (allWires.Length > 0)
            {
                result.Wires = Array.Empty<Wire>();
                if (MeasureUtf8Bytes(result) <= MaxBytes)
                {
                    int keep = LargestWirePrefixThatFits(result, allWires, allWires.Length - 1);
                    result.Wires = Prefix(allWires, keep);
                    return result;
                }
            }

            WireObject[] allObjects = result.Objects;
            if (allObjects.Length > 0)
            {
                result.Objects = Array.Empty<WireObject>();
                if (MeasureUtf8Bytes(result) > MaxBytes)
                {
                    throw new InvalidOperationException(
                        "Scalar-only wire-graph payload exceeded the budget. UnavailableFields is a closed, de-duplicated vocabulary, so this is unreachable by construction — treat it as a broken invariant, not an expected overflow.");
                }

                result.Objects = Prefix(allObjects, LargestObjectPrefixThatFits(result, allObjects, allObjects.Length - 1));
            }

            // 裁剪本身也可能造出悬空线。当前顺序(先清连线再裁对象)不会,但那是顺序的巧合;
            // 在这里再强制一次,保证与裁剪顺序解耦,且只会让结果更小。
            RemoveDanglingWires(result);

            if (MeasureUtf8Bytes(result) > MaxBytes)
            {
                throw new InvalidOperationException("The wire graph could not be reduced to its payload budget.");
            }
            return result;
        }

        /// <summary>与协议冻结的测量边界一致：只计算 <see cref="ControlJson.Serialize{T}(T)"/> 结果的 UTF-8 字节。</summary>
        public static int MeasureUtf8Bytes(WireGraphResult result)
        {
            if (result == null) throw new ArgumentNullException(nameof(result));
            return Encoding.UTF8.GetByteCount(ControlJson.Serialize(result));
        }

        static int LargestWirePrefixThatFits(WireGraphResult result, Wire[] values, int maximum)
        {
            int low = 0;
            int high = maximum;
            int best = 0;
            while (low <= high)
            {
                int middle = low + ((high - low) / 2);
                result.Wires = Prefix(values, middle);
                if (MeasureUtf8Bytes(result) <= MaxBytes)
                {
                    best = middle;
                    low = middle + 1;
                }
                else
                {
                    high = middle - 1;
                }
            }
            return best;
        }

        static int LargestObjectPrefixThatFits(WireGraphResult result, WireObject[] values, int maximum)
        {
            int low = 0;
            int high = maximum;
            int best = 0;
            while (low <= high)
            {
                int middle = low + ((high - low) / 2);
                result.Objects = Prefix(values, middle);
                if (MeasureUtf8Bytes(result) <= MaxBytes)
                {
                    best = middle;
                    low = middle + 1;
                }
                else
                {
                    high = middle - 1;
                }
            }
            return best;
        }

        static T[] Prefix<T>(T[] values, int count)
        {
            if (count == 0) return Array.Empty<T>();
            var result = new T[count];
            Array.Copy(values, result, count);
            return result;
        }

        static void RemoveDanglingWires(WireGraphResult result)
        {
            var retained = new HashSet<Guid>();
            foreach (WireObject item in result.Objects) retained.Add(item.Id);

            var wires = new List<Wire>(result.Wires.Length);
            foreach (Wire wire in result.Wires)
            {
                // 端点为 null 的连线一律丢弃:它表达不出任何拓扑,留着只会把 NRE 推迟到调用方。
                // `Apply` 的比较器会挡住这种形状,但连线只有一条时 `Array.Sort` 根本不调比较器。
                if (wire?.From == null || wire.To == null) continue;
                if (retained.Contains(wire.From.ObjectId) && retained.Contains(wire.To.ObjectId)) wires.Add(wire);
            }
            result.Wires = wires.ToArray();
        }
    }
}
