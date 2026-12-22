// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text;
using System.Text.RegularExpressions;
using AiMo.Common.Capture;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Tests;

public class CaptureClipboardTests
{
    [Fact]
    public void HtmlOffsetsAndUnicodeRecordRoundTripWithoutImageRef()
    {
        var record = new JObject { ["schemaVersion"] = "aimo/view-capture/v2", ["viewportName"] = "透视 🏠", ["imageRef"] = new JObject() };
        string html = CaptureClipboard.Html(record, "iVBORw0KGgo=")!;
        byte[] bytes = Encoding.UTF8.GetBytes(html);
        int Offset(string key) => int.Parse(Regex.Match(html, key + @":(\d+)").Groups[1].Value);
        Assert.Equal(bytes.Length, Offset("EndHTML"));
        string fragment = Encoding.UTF8.GetString(bytes, Offset("StartFragment"), Offset("EndFragment") - Offset("StartFragment"));
        Assert.StartsWith("<img src=\"data:image/png;base64,iVBORw0KGgo=\"", fragment);
        string encoded = Regex.Match(fragment, "data-aimo-capture=\"([^\"]+)\"").Groups[1].Value.Replace('-', '+').Replace('_', '/');
        encoded = encoded.PadRight((encoded.Length + 3) / 4 * 4, '=');
        var decoded = JObject.Parse(Encoding.UTF8.GetString(Convert.FromBase64String(encoded)));
        Assert.Equal("透视 🏠", (string?)decoded["viewportName"]);
        Assert.Null(decoded["imageRef"]);
        Assert.NotNull(record["imageRef"]);
    }

    [Fact]
    public void OversizeUtf8RecordFallsBackToImageOnly()
    {
        Assert.Null(CaptureClipboard.Html(new JObject { ["name"] = new string('中', CaptureClipboard.MaximumRecordBytes / 3 + 1) }, "AA=="));
        int overhead = Encoding.UTF8.GetByteCount("{\"name\":\"\"}");
        Assert.NotNull(CaptureClipboard.Html(new JObject { ["name"] = new string('a', CaptureClipboard.MaximumRecordBytes - overhead) }, "AA=="));
        Assert.Null(CaptureClipboard.Html(new JObject { ["name"] = new string('a', CaptureClipboard.MaximumRecordBytes - overhead + 1) }, "AA=="));
    }
}
