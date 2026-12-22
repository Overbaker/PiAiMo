// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.Versioning;
using Microsoft.Win32;
using AiMo.Common.Localization;

namespace AiMo.Launcher
{
    /// <summary>
    /// Points the signed-in user's own Rhino registration of the AiMo plug-in at this installation.
    ///
    /// Setup registers AiMo.Rhino.rhp machine-wide (HKLM), but Rhino prefers a per-user (HKCU) registration of the
    /// same plug-in id. A copy once dragged into Rhino or left by the legacy D:\AiMoOutput layout therefore keeps
    /// loading after every upgrade, and the host advertises an old operation catalog. Setup runs elevated and cannot
    /// reach this user's hive; the Launcher runs as the user, so it rewrites such FileName values here. Rhino reads
    /// them on its next start.
    /// </summary>
    [SupportedOSPlatform("windows")]
    internal static class RhinoPluginRegistration
    {
        const string PluginId = "38d7b5db-b410-4490-b7b3-6bd7c21dfd0a";

        /// <summary>Returns one line per registration that was redirected; empty when nothing had to change.</summary>
        internal static IReadOnlyList<string> Repair(string installRoot)
        {
            var repaired = new List<string>();
            foreach (var (major, framework) in new[] { ("7.0", "net48"), ("8.0", "net8") })
            {
                string expected = Path.Combine(installRoot, framework, "AiMo.Rhino.rhp");
                if (!File.Exists(expected)) continue;
                foreach (string path in Registrations(@"Software\McNeel\Rhinoceros\" + major, 4))
                {
                    try
                    {
                        string? current;
                        using (var read = Registry.CurrentUser.OpenSubKey(path)) current = read?.GetValue("FileName") as string;
                        if (current == null || SamePath(current, expected)
                            || !string.Equals(Path.GetFileName(current), "AiMo.Rhino.rhp", StringComparison.OrdinalIgnoreCase)) continue;
                        using var key = Registry.CurrentUser.OpenSubKey(path, true);
                        if (key == null) continue;
                        key.SetValue("FileName", expected);
                        repaired.Add(LauncherText.PluginRegistration(major[0].ToString(), current, expected));
                    }
                    // One protected key must not stop the others, nor Launcher startup.
                    catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.Security.SecurityException) { }
                }
            }
            return repaired;
        }

        /// <summary>
        /// HKCU paths of every key named after the plug-in id within <paramref name="depth"/> levels (Rhino versions place
        /// the per-user entry under Plug-ins or a scheme section), plus its direct children in case FileName sits one
        /// level down. Nothing deeper under the id is touched: that is the plug-in's own settings. Unreadable branches are skipped.
        /// </summary>
        static List<string> Registrations(string path, int depth)
        {
            var found = new List<string>();
            foreach (string name in SubKeys(path))
            {
                string child = path + "\\" + name;
                if (string.Equals(name.Trim('{', '}'), PluginId, StringComparison.OrdinalIgnoreCase))
                {
                    found.Add(child);
                    foreach (string inner in SubKeys(child)) found.Add(child + "\\" + inner);
                }
                else if (depth > 1) found.AddRange(Registrations(child, depth - 1));
            }
            return found;
        }

        static string[] SubKeys(string path)
        {
            try
            {
                using var key = Registry.CurrentUser.OpenSubKey(path);
                return key?.GetSubKeyNames() ?? Array.Empty<string>();
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.Security.SecurityException) { return Array.Empty<string>(); }
        }

        static bool SamePath(string a, string b)
        {
            try { return string.Equals(Path.GetFullPath(a), Path.GetFullPath(b), StringComparison.OrdinalIgnoreCase); }
            catch (Exception error) when (error is ArgumentException || error is NotSupportedException || error is PathTooLongException) { return false; }
        }
    }
}
