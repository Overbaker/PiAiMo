// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Text.RegularExpressions;
using System.Text;

namespace AiMo.Common.Installation
{
    internal static class SetupPolicy
    {
        internal static string QuoteArgument(string value)
        {
            if (value.IndexOf('\0') >= 0) throw new ArgumentException("NUL in command argument.");
            var quoted = new StringBuilder("\"");
            int slashes = 0;
            foreach (char c in value)
            {
                if (c == '\\') { slashes++; continue; }
                quoted.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
                quoted.Append(c); slashes = 0;
            }
            quoted.Append('\\', slashes * 2); quoted.Append('"');
            return quoted.ToString();
        }

        internal static int AfterInstall(bool exited, int? vendorExit, bool verified)
        {
            if (!exited) return 5;
            if (!vendorExit.HasValue) return 6;
            if (vendorExit == 3010 || vendorExit == 1641) return 3010;
            if (vendorExit != 0) return 6;
            return verified ? 0 : 7;
        }

        internal static bool HasDesktopRuntime(string lines) =>
            Array.Exists(lines.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries), line =>
                Regex.IsMatch(line, @"^Microsoft\.WindowsDesktop\.App 8\.0\.\d+ \[[^\r\n]+\]\s*$") &&
                line.IndexOf(@"\Program Files (x86)\", StringComparison.OrdinalIgnoreCase) < 0);

        internal static bool SafeRelativeName(string name)
        {
            if (string.IsNullOrEmpty(name) || name.StartsWith("/", StringComparison.Ordinal) ||
                Regex.IsMatch(name, "[\\\\:\"$\\x00-\\x1f]")) return false;
            foreach (string part in name.Split('/'))
                if (part.Length == 0 || part == "." || part == ".." || part.EndsWith(".", StringComparison.Ordinal) ||
                    part.EndsWith(" ", StringComparison.Ordinal) ||
                    Regex.IsMatch(part, @"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)", RegexOptions.IgnoreCase)) return false;
            return true;
        }
    }
}
