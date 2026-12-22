// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Globalization;
using System.IO;
using AiMo.Common.Diagnostics;

namespace AiMo.Launcher
{
    internal sealed class LauncherLog
    {
        readonly RollingLogWriter writer;

        LauncherLog(string directory)
        {
            Directory = directory;
            writer = new RollingLogWriter(directory, "launcher");
        }

        public static LauncherLog OpenDefault() => new LauncherLog(Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AiMo", "Logs"));

        public string Directory { get; }

        static readonly string Home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);

        /// <summary>Router and Launcher output can echo headers or paths, so lines are redacted before they reach disk.</summary>
        public void Write(string source, string line) => writer.Write(
            DateTime.UtcNow.ToString("O", CultureInfo.InvariantCulture) + " [" + source + "] " + DiagnosticsRedactor.Redact(line, Home));
    }
}
