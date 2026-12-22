// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Capture
{
    /// <summary>
    /// One UTF-8 JSON line, including LF, at most 12 MiB. The owner-only capture
    /// pipe and %LOCALAPPDATA%\AiMo\capture-spool\{captureId}.json use identical
    /// bytes (no BOM). Spool writers atomically publish at most 20 complete files;
    /// the connector removes each only after absorption. See capture-inbox.ts.
    /// </summary>
    public sealed class CaptureFrame
    {
        [JsonProperty("kind")]
        public string Kind { get; set; } = "capture.push";

        /// <summary>
        /// ViewCaptureRecord v2 with captureId and without imageRef, as defined by
        /// packages/contracts/protocol/schema.json. Retain the versioned record as
        /// JSON so optional host fields survive without a second schema definition.
        /// </summary>
        [JsonProperty("record")]
        public JObject Record { get; set; } = new JObject();

        [JsonProperty("imagePngBase64", NullValueHandling = NullValueHandling.Ignore)]
        public string? ImagePngBase64 { get; set; }
    }

    /// <summary>
    /// Successful replies carry captureId and state (queued or sent); failures
    /// carry code and optional detail (at most 300 characters).
    /// </summary>
    public sealed class CaptureFrameReply
    {
        [JsonProperty("ok")]
        public bool Ok { get; set; }

        [JsonProperty("captureId", NullValueHandling = NullValueHandling.Ignore)]
        public string? CaptureId { get; set; }

        [JsonProperty("state", NullValueHandling = NullValueHandling.Ignore)]
        public string? State { get; set; }

        [JsonProperty("code", NullValueHandling = NullValueHandling.Ignore)]
        public string? Code { get; set; }

        [JsonProperty("detail", NullValueHandling = NullValueHandling.Ignore)]
        public string? Detail { get; set; }
    }
}
