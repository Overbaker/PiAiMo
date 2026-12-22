// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Common.Naming
{
    public static class ComponentDisplayLabelHelper
    {
        static readonly HashSet<string> GenericLabels = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "Skill run",
            "Grasshopper skill run",
            "Rhino skill run",
            "AiMoGH",
        };

        public static string GetShortInstanceId(Guid instanceGuid)
        {
            return instanceGuid.ToString("N").Substring(0, 2).ToUpperInvariant();
        }

        public static string NormalizeDisplayLabel(string rawLabel, string fallbackLabel = "AiMoGH")
        {
            if (string.IsNullOrWhiteSpace(rawLabel))
            {
                return fallbackLabel;
            }

            string singleLineLabel = string.Join(
                " ",
                rawLabel
                    .Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries)
                    .Select(x => x.Trim())
                    .Where(x => !string.IsNullOrWhiteSpace(x)));

            if (string.IsNullOrWhiteSpace(singleLineLabel))
            {
                return fallbackLabel;
            }

            if (GenericLabels.Contains(singleLineLabel))
            {
                return fallbackLabel;
            }

            if (singleLineLabel.Length > 40)
            {
                singleLineLabel = singleLineLabel.Substring(0, 40).TrimEnd();
            }

            return singleLineLabel;
        }

        public static string FormatDisplayTag(Guid instanceGuid, string rawLabel, string fallbackLabel = "AiMoGH")
        {
            return $"[{GetShortInstanceId(instanceGuid)}] {NormalizeDisplayLabel(rawLabel, fallbackLabel)}";
        }
    }
}
