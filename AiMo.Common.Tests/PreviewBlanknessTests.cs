// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Operations;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>空视口判定:run 1580d00f 的两张 GH 预览是纯灰背景 + 左下角轴向标记。</summary>
    public sealed class PreviewBlanknessTests
    {
        const int Width = 1400, Height = 1100, Stride = Width * 4;

        static byte[] Fill(byte r, byte g, byte b)
        {
            var pixels = new byte[Stride * Height];
            for (int i = 0; i < pixels.Length; i += 4) { pixels[i] = b; pixels[i + 1] = g; pixels[i + 2] = r; pixels[i + 3] = 255; }
            return pixels;
        }

        static void Rect(byte[] pixels, int x0, int y0, int x1, int y1, byte value)
        {
            for (int y = y0; y < y1; y++)
                for (int x = x0; x < x1; x++)
                {
                    int o = y * Stride + x * 4;
                    pixels[o] = pixels[o + 1] = pixels[o + 2] = value;
                }
        }

        [Fact]
        public void AnEmptyViewportWithOnlyTheAxisGizmoIsBlank()
        {
            byte[] pixels = Fill(157, 164, 171);
            Rect(pixels, 30, 1020, 75, 1070, 60);
            Assert.True(PreviewBlanknessTests_IsBlank(pixels));
        }

        [Fact]
        public void DrawnGeometryIsNotBlank()
        {
            byte[] pixels = Fill(157, 164, 171);
            Rect(pixels, 300, 200, 1100, 800, 235);
            Rect(pixels, 500, 300, 520, 700, 40);
            Assert.False(PreviewBlanknessTests_IsBlank(pixels));
        }

        [Fact]
        public void AMismatchedBufferIsRejected()
        {
            Assert.Throws<ArgumentException>(() => PreviewBlankness.IsBlank(new byte[16], Width, Height, Stride));
        }

        // —— 截图有效性投影(aimo-continuation-integrity 4.6)——

        [Fact]
        public void AUniformImageIsClassifiedInvalidBlank()
        {
            byte[] pixels = Fill(157, 164, 171);
            Assert.Equal(PreviewBlankness.ValidityInvalidBlank, PreviewBlankness.Validity(PreviewBlankness.TryIsBlank(pixels, Width, Height, Stride)));
        }

        [Fact]
        public void NearUniformSensorNoiseIsStillBlank()
        {
            // 容差内的抖动(±3)不是画面内容:空视口经 GPU 抖动/压缩后仍判空。
            byte[] pixels = Fill(157, 164, 171);
            var random = new Random(7);
            for (int i = 0; i < pixels.Length; i += 4)
            {
                int delta = random.Next(-3, 4);
                pixels[i] = (byte)(171 + delta); pixels[i + 1] = (byte)(164 + delta); pixels[i + 2] = (byte)(157 + delta);
            }
            Assert.Equal(PreviewBlankness.ValidityInvalidBlank, PreviewBlankness.Validity(PreviewBlankness.TryIsBlank(pixels, Width, Height, Stride)));
        }

        [Fact]
        public void DrawnGeometryIsClassifiedValid()
        {
            byte[] pixels = Fill(157, 164, 171);
            Rect(pixels, 300, 200, 1100, 800, 235);
            Assert.Equal(PreviewBlankness.ValidityValid, PreviewBlankness.Validity(PreviewBlankness.TryIsBlank(pixels, Width, Height, Stride)));
        }

        [Fact]
        public void AFailedDetectionIsUnknownNotValid()
        {
            Assert.Null(PreviewBlankness.TryIsBlank(new byte[16], Width, Height, Stride));
            Assert.Equal(PreviewBlankness.ValidityUnknown, PreviewBlankness.Validity(null));
            Assert.False(string.IsNullOrEmpty(PreviewBlankness.DetectorVersion));
        }

        static bool PreviewBlanknessTests_IsBlank(byte[] pixels) => PreviewBlankness.IsBlank(pixels, Width, Height, Stride);
    }
}
