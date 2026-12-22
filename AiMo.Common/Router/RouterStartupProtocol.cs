// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
#if NET8_0_OR_GREATER
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;

namespace AiMo.Common.Router
{
    internal readonly record struct RouterStartupRecord(
        string State, int ProcessId, int OwnerProcessId, string PipeName, string? FailureCode = null);

    /// <summary>Private child stdout protocol. Diagnostic text is never a startup record.</summary>
    internal static class RouterStartupProtocol
    {
        public const string Schema = "aimo.router.start/v1";
        public const int MaxCharacters = 2048;
        static readonly HashSet<string> Fields = new(StringComparer.Ordinal)
            { "schema", "state", "processId", "ownerProcessId", "pipeName", "failureCode" };

        public static string Serialize(RouterStartupRecord record)
        {
            if (!Valid(record)) throw new ArgumentException("Invalid Router startup record.", nameof(record));
            return JsonSerializer.Serialize(new
            {
                schema = Schema, state = record.State, processId = record.ProcessId,
                ownerProcessId = record.OwnerProcessId, pipeName = record.PipeName, failureCode = record.FailureCode,
            });
        }

        public static bool TryParse(string? text, out RouterStartupRecord record)
        {
            record = default;
            if (string.IsNullOrWhiteSpace(text) || text.Length > MaxCharacters) return false;
            try
            {
                using JsonDocument document = JsonDocument.Parse(text, new JsonDocumentOptions { MaxDepth = 4 });
                JsonElement root = document.RootElement;
                if (root.ValueKind != JsonValueKind.Object) return false;
                var seen = new HashSet<string>(StringComparer.Ordinal);
                foreach (JsonProperty property in root.EnumerateObject())
                    if (!Fields.Contains(property.Name) || !seen.Add(property.Name)) return false;
                if (seen.Count != Fields.Count || root.GetProperty("schema").GetString() != Schema) return false;
                if (!root.GetProperty("processId").TryGetInt32(out int pid)
                    || !root.GetProperty("ownerProcessId").TryGetInt32(out int ownerPid)) return false;
                var candidate = new RouterStartupRecord(root.GetProperty("state").GetString()!, pid, ownerPid,
                    root.GetProperty("pipeName").GetString()!, root.GetProperty("failureCode").GetString());
                if (!Valid(candidate)) return false;
                record = candidate;
                return true;
            }
            catch (Exception error) when (error is JsonException or InvalidOperationException or KeyNotFoundException)
            { return false; }
        }

        public static bool Matches(RouterStartupRecord record, int childPid, int ownerPid, string pipeName) =>
            Valid(record) && record.ProcessId == childPid && record.OwnerProcessId == ownerPid
            && string.Equals(record.PipeName, pipeName, StringComparison.Ordinal);

        static bool Valid(RouterStartupRecord record) =>
            record.State is "ready" or "existing" or "failed"
            && record.ProcessId > 0 && record.OwnerProcessId >= 0
            && !string.IsNullOrWhiteSpace(record.PipeName) && record.PipeName.Length <= 256
            && !record.PipeName.Any(char.IsControl)
            && (record.State == "failed"
                ? record.FailureCode is { Length: > 0 and <= 64 }
                  && record.FailureCode.All(c => c is >= 'a' and <= 'z' or >= '0' and <= '9' or '_')
                : record.FailureCode == null);
    }
}
#endif
