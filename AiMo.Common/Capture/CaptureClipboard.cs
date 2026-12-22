// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Globalization;
using System.Text;
using AiMo.Common.Transport;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Capture
{
    /// <summary>Host-neutral clipboard HTML. Offsets are UTF-8 byte offsets, including the CF_HTML header.</summary>
    public static class CaptureClipboard
    {
        public const int MaximumRecordBytes = 512 * 1024;

        public static string? Html(JObject record, string pngBase64)
        {
            var copy = (JObject)record.DeepClone();
            copy.Remove("imageRef");
            byte[] json = Encoding.UTF8.GetBytes(ControlJson.Serialize(copy));
            if (json.Length > MaximumRecordBytes) return null;
            string encoded = Convert.ToBase64String(json).TrimEnd('=').Replace('+', '-').Replace('/', '_');
            string fragment = "<img src=\"data:image/png;base64," + pngBase64 + "\" alt=\"AiMo capture\" data-aimo-capture=\"" + encoded + "\">";
            const string before = "<html><body><!--StartFragment-->";
            const string after = "<!--EndFragment--></body></html>";
            const string header = "Version:1.0\r\nStartHTML:{0:D10}\r\nEndHTML:{1:D10}\r\nStartFragment:{2:D10}\r\nEndFragment:{3:D10}\r\n";
            int start = Encoding.UTF8.GetByteCount(string.Format(CultureInfo.InvariantCulture, header, 0, 0, 0, 0));
            int fragmentStart = start + Encoding.UTF8.GetByteCount(before);
            int fragmentEnd = fragmentStart + Encoding.UTF8.GetByteCount(fragment);
            return string.Format(CultureInfo.InvariantCulture, header, start, fragmentEnd + Encoding.UTF8.GetByteCount(after), fragmentStart, fragmentEnd) + before + fragment + after;
        }
    }
}
