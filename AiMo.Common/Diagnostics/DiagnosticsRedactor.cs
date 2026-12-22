// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Text;
using System.Text.RegularExpressions;

namespace AiMo.Common.Diagnostics
{
    internal static class DiagnosticsRedactor
    {
        public const string Marker = "[redacted]";
        const RegexOptions Options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
        const string SecretNames = "deviceSecret|deviceCredential|deviceToken|refreshToken|accessToken|password|uploadTicket|pairingCode|clientSecret|credential|credentials|token|authorization|cookie|secret|ticket|access_token|refresh_token|device_secret|upload_ticket|pairing_code";

        public static string Redact(string text, string homeDirectory) => Redact(text, homeDirectory, out _);

        public static string Redact(string text, string homeDirectory, out int redactions)
        {
            int count = 0;
            string result = text ?? string.Empty;
            result = RedactJsonFields(result, ref count);
            // Credentials serialized inside another JSON string keep their key only in escaped form.
            result = Replace(result, @"(\\""(?:" + SecretNames + @")\\""\s*:\s*\\"")(?:[^""\\]|\\(?!""))*(\\"")", m => m.Groups[1].Value + Marker + m.Groups[2].Value, ref count);
            string trimmed = result.TrimStart();
            bool structured = trimmed.StartsWith("{", StringComparison.Ordinal) || trimmed.StartsWith("[", StringComparison.Ordinal);
            string headerValue = structured ? @"(?:\\.|[^""\\\r\n])+" : @"[^\r\n]+";
            result = Replace(result, @"(?m)(\b(?:Authorization|Cookie|Set-Cookie)\s*:\s*)" + headerValue, m => m.Groups[1].Value + Marker, ref count);
            result = Replace(result, @"(\bbearer\s+)[A-Za-z0-9._~+/-]+=*", m => m.Groups[1].Value + Marker, ref count);
            result = Replace(result, @"([?&](?:ticket|uploadTicket|access_token|refresh_token|pairingCode)=)[^&\s#""\\]+", m => m.Groups[1].Value + Marker, ref count);
            result = Replace(result, @"(\b(?:" + SecretNames + @")\s*[=:]\s*)[^\s,;\r\n&\#""'\\]+", m => m.Groups[1].Value + Marker, ref count);
            result = Replace(result, @"(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])", _ => Marker, ref count);
            // Key-independent: a token whose key was lost (split line, cut tail, nested escape) still looks like one.
            result = Replace(result, @"(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{24,}(?![A-Za-z0-9_-])", m => LooksLikeToken(m.Value) ? Marker : m.Value, ref count);
            if (!string.IsNullOrEmpty(homeDirectory))
            {
                string home = homeDirectory.TrimEnd('\\', '/');
                if (home.Length != 0)
                {
                    var pattern = new StringBuilder();
                    foreach (char c in home)
                        pattern.Append(c == '\\' || c == '/' ? @"[\\/]" : Regex.Escape(c.ToString()));
                    // JSON escapes path separators before the final bundle pass.
                    result = Replace(result, Regex.Escape(home.Replace("\\", "\\\\")) + @"(?=$|[\\/\s""'])", _ => "%USERPROFILE%", ref count);
                    result = Replace(result, pattern.ToString() + @"(?=$|[\\/\s""'])", _ => "%USERPROFILE%", ref count);
                }
            }
            redactions = count;
            return result;
        }

        static bool LooksLikeToken(string value)
        {
            bool lower = false, upper = false, digit = false, hex = true;
            foreach (char c in value)
            {
                lower |= c >= 'a' && c <= 'z'; upper |= c >= 'A' && c <= 'Z'; digit |= c >= '0' && c <= '9';
                hex &= c == '-' || (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F');
            }
            return lower && upper && digit && !hex;
        }

        static string RedactJsonFields(string text, ref int count)
        {
            var output = new StringBuilder();
            int position = 0;
            foreach (Match match in Regex.Matches(text, @"""(?:" + SecretNames + @")""\s*:\s*", Options))
            {
                if (match.Index < position) continue;
                int start = match.Index + match.Length;
                int end = JsonValueEnd(text, start);
                if (end <= start) continue;
                output.Append(text, position, start - position);
                string replacement = "\"" + Marker + "\"";
                output.Append(replacement);
                if (!string.Equals(text.Substring(start, end - start), replacement, StringComparison.Ordinal)) count++;
                position = end;
            }
            return output.Append(text, position, text.Length - position).ToString();
        }

        static int JsonValueEnd(string text, int start)
        {
            int depth = 0;
            bool quoted = false;
            for (int i = start; i < text.Length; i++)
            {
                char c = text[i];
                if (quoted)
                {
                    if (c == '\\') { i++; continue; }
                    if (c == '"')
                    {
                        quoted = false;
                        if (depth == 0) return i + 1;
                    }
                }
                else if (c == '"') quoted = true;
                else if (c == '{' || c == '[') depth++;
                else if (c == '}' || c == ']')
                {
                    if (depth == 0) return i;
                    if (--depth == 0) return i + 1;
                }
                else if (depth == 0 && (c == ',' || char.IsWhiteSpace(c))) return i;
            }
            return text.Length;
        }

        static string Replace(string text, string pattern, MatchEvaluator replacement, ref int count)
        {
            int changed = 0;
            string result = Regex.Replace(text, pattern, match =>
            {
                string value = replacement(match);
                if (!string.Equals(value, match.Value, StringComparison.Ordinal)) changed++;
                return value;
            }, Options);
            count += changed;
            return result;
        }
    }
}
