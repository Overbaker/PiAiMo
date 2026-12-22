// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Text;

namespace AiMo.Common.Installation
{
    // The installer UI polls one "<percent> <phase>" line. Reporting is best effort and never fails Setup.
    public static class SetupProgress
    {
        private static string? path;
        private static string phase = "";
        private static int floor, ceiling, last = -1;
        private static long units, done;

        public static void Start(string file) { path = file; phase = ""; last = -1; }

        public static void Stop() => path = null;

        // Each phase owns [from, to] of the bar and expects `work` ticks (one per hashed, copied or protected entry).
        public static void Phase(string name, int from, int to, long work)
        {
            phase = name; floor = from; ceiling = to; units = Math.Max(1, work); done = 0;
            Write(from, true);
        }

        public static void Tick()
        {
            if (path == null) return;
            done++;
            Write(Percent(floor, ceiling, done, units), false);
        }

        public static int Percent(int from, int to, long done, long units) =>
            from + (int)((to - from) * Math.Min(Math.Max(done, 0), units) / Math.Max(1, units));

        public static string Format(int percent, string phase) => percent + " " + phase;

        private static void Write(int percent, bool force)
        {
            if (path == null || (!force && percent == last)) return;
            try
            {
                byte[] bytes = Encoding.ASCII.GetBytes(Format(percent, phase));
                using (var stream = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete))
                    stream.Write(bytes, 0, bytes.Length);
                // Only a published value counts: a sharing collision with the polling installer retries on the next tick.
                last = percent;
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}
