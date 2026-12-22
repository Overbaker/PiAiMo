// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
#if NET8_0_OR_GREATER
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;

namespace AiMo.Common.Router
{
    internal enum ConnectorLauncherPhase { Starting, Unpaired, Paired, Authorizing, Connecting, Online, Offline, Draining, External, Failed, Stopped }
    internal readonly record struct ConnectorLauncherState(ConnectorLauncherPhase Phase, bool? Paired, string CloudUrl,
        string? DeviceId, int ActiveExecutions, string? ErrorCode);
    internal readonly record struct ConnectorLauncherMessage(long Sequence, int ProcessId, int OwnerProcessId,
        string Kind, ConnectorLauncherState? State, Guid? RequestId, bool? Ok, string? ErrorCode);

    internal static class ConnectorFirstRunPolicy
    {
        public static bool ShouldBegin(ConnectorLauncherPhase phase, bool attempted, bool launcherChanging, bool cloudChanging) =>
            phase == ConnectorLauncherPhase.Unpaired && !attempted && !launcherChanging && !cloudChanging;
    }

    internal static class ConnectorLauncherProtocol
    {
        public const string Schema = "aimo.connector.launcher/v1";
        public const int MaxCharacters = 8192;
        static readonly HashSet<string> Common = new(StringComparer.Ordinal)
            { "schemaVersion", "sequence", "processId", "ownerProcessId", "kind" };
        public static string Command(string action, Guid requestId)
        {
            if (requestId == Guid.Empty || action is not ("status" or "login" or "connect" or "disconnect" or "shutdown"))
                throw new ArgumentException("Invalid Connector command.");
            return JsonSerializer.Serialize(new { schemaVersion = Schema, requestId = requestId.ToString("D"), action });
        }
        public static string PairCommand(Guid requestId, string pairingId, string pairingCode)
        {
            if (requestId == Guid.Empty || !Guid.TryParseExact(pairingId, "D", out Guid pairing) || pairing == Guid.Empty
                || pairingCode == null || pairingCode.Length != 43 || pairingCode.Any(c => !(char.IsAsciiLetterOrDigit(c) || c is '_' or '-')))
                throw new ArgumentException("Invalid Connector pairing command.");
            return JsonSerializer.Serialize(new { schemaVersion = Schema, requestId = requestId.ToString("D"), action = "pair",
                pairingId = pairing.ToString("D"), pairingCode });
        }
        public static bool TryParse(string? text, int childPid, int ownerPid, long previousSequence, out ConnectorLauncherMessage message)
        {
            message = default;
            if (string.IsNullOrWhiteSpace(text) || text.Length > MaxCharacters) return false;
            try
            {
                using var document = JsonDocument.Parse(text, new JsonDocumentOptions { MaxDepth = 4 });
                var root = document.RootElement;
                if (root.ValueKind != JsonValueKind.Object || root.GetProperty("schemaVersion").GetString() != Schema) return false;
                int pid = root.GetProperty("processId").GetInt32(), owner = root.GetProperty("ownerProcessId").GetInt32();
                long sequence = root.GetProperty("sequence").GetInt64();
                if (pid != childPid || owner != ownerPid || pid <= 0 || owner <= 0 || sequence <= previousSequence || sequence > 9007199254740991) return false;
                string? kind = root.GetProperty("kind").GetString();
                string[] extra = kind switch
                {
                    "state" => new[] { "phase", "paired", "cloudUrl", "deviceId", "activeExecutions", "errorCode" },
                    "reply" => new[] { "requestId", "ok", "errorCode" },
                    "diagnostic" => new[] { "errorCode" },
                    _ => Array.Empty<string>(),
                };
                if (extra.Length == 0) return false;
                var expected = new HashSet<string>(Common, StringComparer.Ordinal); expected.UnionWith(extra);
                var seen = new HashSet<string>(StringComparer.Ordinal);
                foreach (var property in root.EnumerateObject()) if (!expected.Contains(property.Name) || !seen.Add(property.Name)) return false;
                if (seen.Count != expected.Count) return false;
                string? error = root.GetProperty("errorCode").GetString();
                if (error != null && (error.Length is < 1 or > 80 || error.Any(c => !(char.IsAsciiLetterOrDigit(c) || c == '_')))) return false;
                if (kind == "state")
                {
                    string phaseText = root.GetProperty("phase").GetString()!;
                    if (!Enum.TryParse<ConnectorLauncherPhase>(phaseText, true, out var phase)
                        || phase.ToString().ToLowerInvariant() != phaseText) return false;
                    var pairedValue = root.GetProperty("paired");
                    bool? paired = pairedValue.ValueKind == JsonValueKind.Null ? null : pairedValue.GetBoolean();
                    string origin = root.GetProperty("cloudUrl").GetString()!;
                    if (!Uri.TryCreate(origin, UriKind.Absolute, out var url) || url.Scheme != "https" || url.UserInfo.Length != 0
                        || url.Query.Length != 0 || url.Fragment.Length != 0 || url.AbsolutePath != "/") return false;
                    string? deviceId = root.GetProperty("deviceId").GetString();
                    int active = root.GetProperty("activeExecutions").GetInt32();
                    if (active < 0 || active > 1024 || deviceId is { Length: > 128 } || (deviceId != null && deviceId.Any(char.IsControl))) return false;
                    if ((paired == true && string.IsNullOrWhiteSpace(deviceId)) || (paired == false && deviceId != null)) return false;
                    if (phase is ConnectorLauncherPhase.Online or ConnectorLauncherPhase.Connecting or ConnectorLauncherPhase.Offline && paired != true) return false;
                    message = new(sequence, pid, owner, kind, new(phase, paired, origin, deviceId, active, error), null, null, error);
                }
                else if (kind == "reply")
                {
                    if (!Guid.TryParseExact(root.GetProperty("requestId").GetString(), "D", out Guid id) || id == Guid.Empty) return false;
                    bool ok = root.GetProperty("ok").GetBoolean();
                    if (ok && error != null) return false;
                    message = new(sequence, pid, owner, kind, null, id, ok, error);
                }
                else message = new(sequence, pid, owner, kind!, null, null, null, error);
                return true;
            }
            catch (Exception error) when (error is JsonException or InvalidOperationException or KeyNotFoundException or FormatException or OverflowException or ArgumentException)
            { return false; }
        }
    }
}
#endif
