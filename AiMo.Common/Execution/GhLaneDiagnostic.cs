// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text.RegularExpressions;

namespace AiMo.Common.Execution
{
    /// <summary>Routing advice for missing GH types; does not add references or permit GH access.</summary>
    public static class GhLaneDiagnostic
    {
        public const string Code = "gh_types_in_rhino_lane";
        public const string Message = "Grasshopper/GH_IO types are unavailable in the Rhino CSharpCode lane. Use GH native operations for GH state, or the GhCode lane on a GhComponent target for GH code. No document was accessed; no repair execution is required.";

        public static bool IsMissingGhType(string diagnosticCode, string message)
        {
            return (diagnosticCode == "CS0103" || diagnosticCode == "CS0234"
                    || diagnosticCode == "CS0246" || diagnosticCode == "CS0400")
                // Roslyn quotes the unresolved name / containing namespace arguments. Do not
                // route an unrelated error merely because its prose mentions Grasshopper.
                && Regex.IsMatch(message ?? "", @"'(?:global::)?(?:Grasshopper|GH_IO)(?:\.[\p{L}\p{N}_]+)*'", RegexOptions.CultureInvariant);
        }

        /// <summary>Read the host compiler's [CSxxxx] Line N: format or Roslyn's error CSxxxx: format.</summary>
        public static bool IsMissingGhTypeInDiagnostics(string diagnostics)
        {
            foreach (Match diagnostic in Regex.Matches(diagnostics ?? "",
                @"(?:\[(?<code>CS\d{4})\] Line \d+:|\berror (?<code>CS\d{4}):) (?<message>[^\r\n]*)", RegexOptions.CultureInvariant))
            {
                string message = diagnostic.Groups["message"].Value;
                int sourcePath = message.IndexOf(" (from:", System.StringComparison.Ordinal);
                if (sourcePath >= 0) message = message.Substring(0, sourcePath);
                if (IsMissingGhType(diagnostic.Groups["code"].Value, message)) return true;
            }
            return false;
        }
    }
}
