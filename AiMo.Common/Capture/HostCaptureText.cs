// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Text.RegularExpressions;
using AiMo.Common.Transport;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Capture
{
    public static class HostCaptureText
    {
        static readonly JObject Text = Load();
        static JObject Load()
        {
            using (var stream = typeof(HostCaptureText).Assembly.GetManifestResourceStream("AiMo.Common.Capture.host-capture.text.ts"))
            using (var reader = new StreamReader(stream!))
            {
                string source = reader.ReadToEnd();
                return ControlJson.Deserialize<JObject>(source.Substring(source.IndexOf('{')).Trim().TrimEnd(';'))!;
            }
        }
        public static string ShortReason(string? detail)
        {
            string text = Regex.Replace(detail ?? "", @"[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+", " ").Trim();
            if (text.Length <= 300) return text;
            return text.Substring(0, char.IsHighSurrogate(text[299]) ? 299 : 300);
        }
        public static string Format(string key, bool chinese, string? detail = null)
        {
            if (key == "queued" || key == "sent") return Get(key, chinese);
            string message = Get(Text["en"]![key] != null ? key : "unexpected", chinese);
            string reason = ShortReason(detail);
            return message + " (" + ShortReason(key) + (reason.Length == 0 ? "" : ": " + reason) + ")";
        }
        public static string FromException(Exception error, bool chinese)
        {
            error = error.GetBaseException();
            string key = error.Message.Split(':')[0];
            if (Text["en"]![key] == null) key = "unexpected";
            return Format(key, chinese, error.GetType().Name + ": " + error.Message);
        }
        public static string Get(string key, bool chinese)
        {
            var language = Text[chinese ? "zh" : "en"]!;
            return (string)(language[key] ?? language["failed"])!;
        }
    }
}
