// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Security;
using System.Text;
using System.Text.RegularExpressions;

namespace AiMo.Common.Localization
{
    public static class LauncherSettings
    {
        static readonly Regex LanguageSetting = new Regex(
            @"\A[ \t\r\n]*\{[ \t\r\n]*""language""[ \t\r\n]*:[ \t\r\n]*""(zh|en)""[ \t\r\n]*\}[ \t\r\n]*\z");

        public static string? Load(string path)
        {
            try
            {
                Match match = LanguageSetting.Match(File.ReadAllText(path));
                return match.Success ? match.Groups[1].Value : null;
            }
            catch (Exception error) when (IsFileError(error)) { return null; }
        }

        public static bool Save(string path, InterfaceLanguage language)
        {
            string? temporary = null;
            try
            {
                string fullPath = Path.GetFullPath(path);
                string directory = Path.GetDirectoryName(fullPath)!;
                Directory.CreateDirectory(directory);
                temporary = Path.Combine(directory, "launcher-settings." + Guid.NewGuid().ToString("N") + ".tmp");
                string value = language == InterfaceLanguage.Chinese ? "zh" : "en";
                File.WriteAllText(temporary, "{\"language\":\"" + value + "\"}", new UTF8Encoding(false));
                if (File.Exists(fullPath)) File.Replace(temporary, fullPath, null);
                else File.Move(temporary, fullPath);
                return true;
            }
            catch (Exception error) when (IsFileError(error)) { return false; }
            finally
            {
                try { if (temporary != null && File.Exists(temporary)) File.Delete(temporary); }
                catch (Exception error) when (IsFileError(error)) { }
            }
        }

        static bool IsFileError(Exception error) => error is IOException || error is UnauthorizedAccessException
            || error is SecurityException || error is ArgumentException || error is NotSupportedException;
    }
}
