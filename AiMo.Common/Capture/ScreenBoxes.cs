// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Common.Capture
{
    public sealed class ScreenPoint
    {
        public ScreenPoint(double x, double y) { X = x; Y = y; }
        public double X { get; }
        public double Y { get; }
    }
    public sealed class ScreenBox
    {
        public double X { get; set; }
        public double Y { get; set; }
        public double W { get; set; }
        public double H { get; set; }
    }
    public static class ScreenBoxes
    {
        static bool Finite(double value) => !double.IsNaN(value) && !double.IsInfinity(value);
        /// <summary>Projected bbox corners in viewport pixels. Empty/offscreen/invalid bounds are absent.</summary>
        public static ScreenBox? Clip(IEnumerable<ScreenPoint> corners, double width, double height)
        {
            var points = corners.ToArray();
            if (!Finite(width) || !Finite(height) || width <= 0 || height <= 0 || points.Length == 0
                || points.Any(p => !Finite(p.X) || !Finite(p.Y))) return null;
            double left = Math.Max(0, points.Min(p => p.X)), top = Math.Max(0, points.Min(p => p.Y));
            double right = Math.Min(width, points.Max(p => p.X)), bottom = Math.Min(height, points.Max(p => p.Y));
            if (right <= left || bottom <= top) return null;
            return new ScreenBox { X = left, Y = top, W = right - left, H = bottom - top };
        }
        public static ScreenBox? Normalize(ScreenBox? box, double width, double height) =>
            box == null || width <= 0 || height <= 0 ? null : new ScreenBox
            { X = box.X / width, Y = box.Y / height, W = box.W / width, H = box.H / height };
    }
}
