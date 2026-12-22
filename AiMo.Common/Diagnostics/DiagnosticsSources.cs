// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;

namespace AiMo.Common.Diagnostics
{
    internal sealed class DiagnosticsSource
    {
        public DiagnosticsSource(string name, string pathTemplate, string glob, bool include, bool recursive = false, string? directoryGlob = null)
        { Name = name; PathTemplate = pathTemplate; Glob = glob; Include = include; Recursive = recursive; DirectoryGlob = directoryGlob; }
        public string Name { get; }
        public string PathTemplate { get; }
        public string Glob { get; }
        public bool Include { get; }
        public bool Recursive { get; }
        public string? DirectoryGlob { get; }
    }

    internal static class DiagnosticsSources
    {
        public static TimeSpan Window => TimeSpan.FromDays(14);
        public static IReadOnlyList<DiagnosticsSource> Rhino { get; } = CreateRhino();

        static IReadOnlyList<DiagnosticsSource> CreateRhino()
        {
            var sources = new List<DiagnosticsSource>();
            foreach (string variable in new[] { "LOCALAPPDATA", "APPDATA" })
                foreach (string version in new[] { "7.0", "8.0" })
                    foreach (string glob in new[] { "*.log", "*.txt", "*.xml" })
                        sources.Add(new DiagnosticsSource("Rhino " + version + " " + variable + " " + glob,
                            "%" + variable + @"%\McNeel\Rhinoceros\" + version, glob, true, true));
            sources.Add(new DiagnosticsSource("Rhino crash dumps", @"%LOCALAPPDATA%\CrashDumps", "Rhino.exe.*.dmp", false));
            foreach (string folder in new[] { "ReportArchive", "ReportQueue" })
                sources.Add(new DiagnosticsSource("Rhino WER " + folder,
                    @"%LOCALAPPDATA%\Microsoft\Windows\WER\" + folder, "Report.wer", true, false, "*Rhino.exe*"));
            return sources.AsReadOnly();
        }
    }
}
