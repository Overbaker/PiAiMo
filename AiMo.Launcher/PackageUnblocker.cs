// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.Versioning;
using AiMo.Common.Localization;

namespace AiMo.Launcher
{
    /// <summary>Removes download-zone metadata only from product binaries inside the installed tree.</summary>
    [SupportedOSPlatform("windows")]
    internal static class PackageUnblocker
    {
        static readonly HashSet<string> ProductExtensions = new(StringComparer.OrdinalIgnoreCase)
            { ".dll", ".exe", ".rhp", ".gha" };

        public static int Unblock(string installationRoot)
        {
            string root = Path.GetFullPath(installationRoot);
            if (!Directory.Exists(root) || (File.GetAttributes(root) & FileAttributes.ReparsePoint) != 0)
                throw new IOException(LauncherText.InstallationRootUnavailable);
            int removed = 0;
            Visit(root, ref removed);
            return removed;
        }

        static void Visit(string directory, ref int removed)
        {
            foreach (string file in Directory.EnumerateFiles(directory))
            {
                if (!ProductExtensions.Contains(Path.GetExtension(file))) continue;
                string zone = file + ":Zone.Identifier";
                if (!File.Exists(zone)) continue;
                File.Delete(zone);
                removed++;
            }
            foreach (string child in Directory.EnumerateDirectories(directory))
            {
                if ((File.GetAttributes(child) & FileAttributes.ReparsePoint) == 0) Visit(child, ref removed);
            }
        }
    }
}
