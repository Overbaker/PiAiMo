// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

namespace AiMo.Common.Installation
{
    // `install <payload> <destination> <uninstaller> <version> [--progress f] [--output f] [--allowed-drives C,D]`
    public sealed class SetupInstallOptions
    {
        public string[] Arguments { get; private set; } = new string[0];
        public string? Progress { get; private set; }
        public string? Output { get; private set; }
        // Raw text; Setup validates it with NormalizeDrives once its transcript is open, so the failure is reported.
        public string? AllowedDrives { get; private set; }

        public static SetupInstallOptions Parse(string[] args)
        {
            var options = new SetupInstallOptions();
            int positional = Math.Min(args.Length, 5);
            options.Arguments = args.Take(positional).ToArray();
            var seen = new HashSet<string>(StringComparer.Ordinal);
            for (int index = positional; index < args.Length; index += 2)
            {
                string name = args[index];
                if (index + 1 >= args.Length || !seen.Add(name)) throw new ArgumentException("Invalid install option: " + name);
                string value = args[index + 1];
                switch (name)
                {
                    case "--progress": options.Progress = value; break;
                    case "--output": options.Output = value; break;
                    case "--allowed-drives": options.AllowedDrives = value; break;
                    default: throw new ArgumentException("Unsupported install option: " + name);
                }
            }
            return options;
        }

        // Same grammar as the Connector's AllowedWorkspaceDrives parser: comma-separated single letters.
        public static string? NormalizeDrives(string text)
        {
            var letters = text.Split(',').Select(value => value.Trim()).ToArray();
            if (letters.Any(value => !Regex.IsMatch(value, "^[A-Za-z]$"))) return null;
            return string.Join(",", letters.Select(value => value.ToUpperInvariant()).Distinct());
        }
    }
}
