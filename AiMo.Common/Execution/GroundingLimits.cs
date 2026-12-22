// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Text;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// Grounding 的尺寸围栏(design §15:Summary 64 KiB / Full 256 KiB)。
    ///
    /// 围栏放在契约里而不是各宿主的 <c>CaptureGrounding</c> 里:两个宿主各写一遍必然长歪,
    /// 而超限的后果不是「输出难看」,是把整帧撑过 16 MiB 让这一轮**整个失败**。
    /// </summary>
    public static class GroundingLimits
    {
        public const int SummaryBytes = 64 * 1024;
        public const int FullBytes = 256 * 1024;

        public static int CapFor(GroundingMode mode) => mode == GroundingMode.Full ? FullBytes : SummaryBytes;

        /// <summary>
        /// 就地把超限的文本字段截断,并挂一条警告说明发生了截断 ——
        /// 静默截断会让调用方把「被切掉的场景」当成「完整的场景」来推理。
        /// </summary>
        public static GroundingSummary? Clamp(GroundingSummary? grounding, GroundingMode mode)
        {
            if (grounding == null) return null;

            int cap = CapFor(mode);
            int used = ByteCount(grounding.Target) + ByteCount(grounding.ActiveView);
            bool truncated = false;

            grounding.Summary = Truncate(grounding.Summary, Math.Max(0, cap - used), ref truncated);
            used += ByteCount(grounding.Summary);
            grounding.Selection = Truncate(grounding.Selection, Math.Max(0, cap - used), ref truncated);
            used += ByteCount(grounding.Selection);
            grounding.CanvasSummary = Truncate(grounding.CanvasSummary, Math.Max(0, cap - used), ref truncated);

            if (truncated)
            {
                var warnings = new string[grounding.Warnings.Length + 1];
                Array.Copy(grounding.Warnings, warnings, grounding.Warnings.Length);
                warnings[warnings.Length - 1] = $"Grounding truncated to the {cap} byte {mode} budget.";
                grounding.Warnings = warnings;
            }
            return grounding;
        }

        static int ByteCount(string? text) => string.IsNullOrEmpty(text) ? 0 : Encoding.UTF8.GetByteCount(text);

        static string? Truncate(string? text, int budget, ref bool truncated)
        {
            if (string.IsNullOrEmpty(text) || ByteCount(text) <= budget) return text;
            truncated = true;
            if (budget <= 0) return "";

            // 按字节裁,但不能把一个多字节字符劈成半个 —— 那会产出无法解码的 JSON。
            byte[] bytes = Encoding.UTF8.GetBytes(text);
            int length = budget;
            while (length > 0 && (bytes[length] & 0xC0) == 0x80) length--;
            return Encoding.UTF8.GetString(bytes, 0, length);
        }
    }
}
