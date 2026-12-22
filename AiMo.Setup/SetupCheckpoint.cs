// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Diagnostics;
#if AIMO_SETUP_FAULT_TEST
using System;
using System.IO;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
[assembly: AssemblyMetadata("AIMO_SETUP_FAULT_INJECTION_BUILD", "true")]
#endif

namespace AiMo.Setup
{
    internal static class SetupCheckpoint
    {
        // Call sites and all injection logic disappear from ordinary builds.
        [Conditional("AIMO_SETUP_FAULT_TEST")]
        internal static void Hit(string point)
        {
#if AIMO_SETUP_FAULT_TEST
            if (Environment.UserName != "WDAGUtilityAccount" ||
                !Assembly.GetExecutingAssembly().Location.StartsWith(@"C:\AiMoInput\faulthelper\", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Fault build is restricted to the owned Sandbox fixture.");
            if (Environment.GetEnvironmentVariable("AIMO_SETUP_FAULT_POINT") != point) return;
            string token = Environment.GetEnvironmentVariable("AIMO_SETUP_FAULT_TOKEN") ?? "";
            if (!Regex.IsMatch(token, "^[a-f0-9]{32}$")) throw new InvalidOperationException("Missing fault fixture identity.");
            string path = Path.Combine(@"C:\AiMoResults", "fault-" + token + "-" + Process.GetCurrentProcess().Id + ".ready");
            byte[] bytes = Encoding.UTF8.GetBytes(point);
            using (var output = new FileStream(path + ".tmp", FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough))
            { output.Write(bytes, 0, bytes.Length); output.Flush(true); }
            File.Move(path + ".tmp", path);
            // The controller must terminate this exact child. Never trigger
            // self-recovery and mistake it for recovery after process death.
            using (var wait = new ManualResetEvent(false)) wait.WaitOne(60000);
            throw new TimeoutException("Fault controller did not terminate the owned child.");
#endif
        }
    }
}
