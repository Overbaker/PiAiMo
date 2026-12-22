// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace AiMo.Common.Diagnostics
{
    internal sealed class DiagnosticsManifestFile
    {
        public string Path { get; set; } = string.Empty;
        public string ArchiveName { get; set; } = string.Empty;
        public long Size { get; set; }
        public DateTime LastWriteTimeUtc { get; set; }
        public DiagnosticsAction Action { get; set; }
        public long IncludedBytes { get; set; }
        public bool Truncated { get; set; }
        public int Redactions { get; set; }
    }

    internal sealed class DiagnosticsUnavailableSource
    {
        public DiagnosticsUnavailableSource(string source, string reason) { Source = source; Reason = reason; }
        public string Source { get; }
        public string Reason { get; }
    }

    internal sealed class DiagnosticsManifest
    {
        public DateTime CreatedUtc { get; set; } = DateTime.UtcNow;
        public IList<DiagnosticsManifestFile> Files { get; } = new List<DiagnosticsManifestFile>();
        public IList<DiagnosticsUnavailableSource> UnavailableSources { get; } = new List<DiagnosticsUnavailableSource>();

        public string ToJson()
        {
            var json = new StringBuilder("{\"schemaVersion\":\"aimo.diagnostics/v1\",\"createdUtc\":");
            Quote(json, CreatedUtc.ToString("O", CultureInfo.InvariantCulture));
            json.Append(",\"files\":[");
            for (int i = 0; i < Files.Count; i++)
            {
                if (i != 0) json.Append(',');
                var file = Files[i];
                json.Append("{\"path\":"); Quote(json, file.Path);
                json.Append(",\"archiveName\":"); Quote(json, file.ArchiveName);
                json.Append(",\"size\":").Append(file.Size.ToString(CultureInfo.InvariantCulture));
                json.Append(",\"mtimeUtc\":"); Quote(json, file.LastWriteTimeUtc.ToString("O", CultureInfo.InvariantCulture));
                json.Append(",\"action\":"); Quote(json, file.Action.ToString());
                json.Append(",\"includedBytes\":").Append(file.IncludedBytes.ToString(CultureInfo.InvariantCulture));
                json.Append(",\"truncated\":").Append(file.Truncated ? "true" : "false");
                json.Append(",\"redactions\":").Append(file.Redactions.ToString(CultureInfo.InvariantCulture)).Append('}');
            }
            json.Append("],\"unavailableSources\":[");
            for (int i = 0; i < UnavailableSources.Count; i++)
            {
                if (i != 0) json.Append(',');
                json.Append("{\"source\":"); Quote(json, UnavailableSources[i].Source);
                json.Append(",\"reason\":"); Quote(json, UnavailableSources[i].Reason);
                json.Append('}');
            }
            return json.Append("]}").ToString();
        }

        static void Quote(StringBuilder json, string value)
        {
            json.Append('"');
            foreach (char c in value)
                switch (c)
                {
                    case '"': json.Append("\\\""); break;
                    case '\\': json.Append("\\\\"); break;
                    case '\b': json.Append("\\b"); break;
                    case '\f': json.Append("\\f"); break;
                    case '\n': json.Append("\\n"); break;
                    case '\r': json.Append("\\r"); break;
                    case '\t': json.Append("\\t"); break;
                    default:
                        if (c < 32 || char.IsSurrogate(c)) json.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        else json.Append(c);
                        break;
                }
            json.Append('"');
        }
    }
}
