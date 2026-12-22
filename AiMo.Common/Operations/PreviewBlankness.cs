// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;

namespace AiMo.Common.Operations
{
    /// <summary>
    /// 判断一张视口截图是不是「什么都没画」:按网格抽样,若几乎所有样本都落在众数颜色附近,
    /// 就是空视口(背景 + 角落的轴向标记)。
    ///
    /// 2026-09-23 真机 run 1580d00f:<c>gh_prepare_preview</c> 报 Framed=true,两次
    /// <c>gh_capture_preview</c> 却都是纯灰视口,而组件数据侧有 118 项输出。截图操作自己知道
    /// 画面是空的,却照常报成功,让模型拿一张空图去做视觉复核。这里只给出判定,不据此失败:
    /// 空图本身仍是模型记录「采集受阻」所需的证据。
    ///
    /// 纯函数、只吃 32 位 BGRA 像素,这样判定能在没有 Rhino/GDI 的环境里测试。
    /// </summary>
    public static class PreviewBlankness
    {
        /// <summary>抽样点中偏离众数颜色的比例不超过它就判空(1400×1100 视口里的轴向标记约占 0.1%)。</summary>
        public const double MaxDetailFraction = 0.005;

        /// <summary>
        /// 判定器版本,随截图结果一起上报(<c>DetectorVersion</c>)。**阈值、抽样网格或容差任何一项变了都要换版本**:
        /// 云端据此区分「同一判据下的空图」与「换了判据后的结论」。
        /// </summary>
        public const string DetectorVersion = "preview-blankness/1";

        // —— 截图有效性(aimo-continuation-integrity 4.6)——
        // 截图结果的 CaptureValidity 取值。invalid_blank 的图照常返回(它是记录「采集受阻」的证据),
        // 但不得作为视觉复核通过的依据;unknown = 判定未能执行,调用方仍须真的读图。

        public const string ValidityValid = "valid";
        public const string ValidityInvalidBlank = "invalid_blank";
        public const string ValidityUnknown = "unknown";

        /// <summary>把判定结果投影成 <c>CaptureValidity</c>;<paramref name="blank"/> 为 null(判定未执行或失败)即 unknown。</summary>
        public static string Validity(bool? blank) =>
            blank == null ? ValidityUnknown : blank.Value ? ValidityInvalidBlank : ValidityValid;

        /// <summary>判定且不抛:像素缓冲与所述尺寸不符时返回 null(unknown),截图本身不因判定失败而失败。</summary>
        public static bool? TryIsBlank(byte[] bgra, int width, int height, int stride)
        {
            try
            {
                return IsBlank(bgra, width, height, stride);
            }
            catch (ArgumentException)
            {
                return null;
            }
        }

        public static bool IsBlank(byte[] bgra, int width, int height, int stride, int grid = 64, int tolerance = 6)
        {
            if (bgra == null || width <= 0 || height <= 0 || stride < width * 4 || bgra.Length < stride * (height - 1) + width * 4)
            {
                throw new ArgumentException("Pixel buffer does not match the stated 32-bit BGRA dimensions.");
            }
            int columns = Math.Min(grid, width), rows = Math.Min(grid, height);
            var samples = new int[columns * rows];
            var counts = new Dictionary<int, int>();
            int index = 0;
            for (int row = 0; row < rows; row++)
            {
                int y = (int)((row + 0.5) * height / rows);
                for (int column = 0; column < columns; column++)
                {
                    int x = (int)((column + 0.5) * width / columns);
                    int offset = y * stride + x * 4;
                    int color = bgra[offset] | bgra[offset + 1] << 8 | bgra[offset + 2] << 16;
                    samples[index++] = color;
                    counts[color] = counts.TryGetValue(color, out int count) ? count + 1 : 1;
                }
            }
            int modal = 0, best = -1;
            foreach (KeyValuePair<int, int> entry in counts)
            {
                if (entry.Value > best) { best = entry.Value; modal = entry.Key; }
            }
            int detail = 0;
            foreach (int color in samples)
            {
                if (Distance(color, modal) > tolerance) detail++;
            }
            return detail <= samples.Length * MaxDetailFraction;
        }

        static int Distance(int a, int b) => Math.Max(
            Math.Abs((a & 0xFF) - (b & 0xFF)),
            Math.Max(Math.Abs((a >> 8 & 0xFF) - (b >> 8 & 0xFF)), Math.Abs((a >> 16 & 0xFF) - (b >> 16 & 0xFF))));
    }
}
