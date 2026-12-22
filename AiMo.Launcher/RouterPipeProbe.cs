// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO;
using System.Linq;
using System.Runtime.Versioning;

namespace AiMo.Launcher
{
    /// <summary>Checks pipe-name existence without connecting or occupying a Router listener slot.</summary>
    [SupportedOSPlatform("windows")]
    static class RouterPipeProbe
    {
        /// <summary>Enumerate names; File.Exists can attempt to open a pipe.</summary>
        const string PipeDirectory = @"\\.\pipe\";

        public static bool Exists(string pipeName)
        {
            if (string.IsNullOrEmpty(pipeName)) return false;
            try
            {
                return Directory.EnumerateFiles(PipeDirectory)
                    .Select(Path.GetFileName)
                    .Any(name => string.Equals(name, pipeName, System.StringComparison.OrdinalIgnoreCase));
            }
            catch (IOException)
            {
                // An unreadable directory cannot confirm readiness.
                return false;
            }
            catch (System.UnauthorizedAccessException)
            {
                // Other accounts can own inaccessible entries in the machine-wide pipe directory.
                return false;
            }
        }
    }
}
