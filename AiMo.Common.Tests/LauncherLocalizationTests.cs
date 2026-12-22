// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using AiMo.Common.Localization;
using Xunit;

namespace AiMo.Common.Tests
{
    public class LauncherLocalizationTests
    {
        [Theory]
        [InlineData(null, "zh-CN", InterfaceLanguage.Chinese)]
        [InlineData(null, "zh-TW", InterfaceLanguage.Chinese)]
        [InlineData(null, "ZH-hant", InterfaceLanguage.Chinese)]
        [InlineData(null, "en-GB", InterfaceLanguage.English)]
        [InlineData(null, "ja-JP", InterfaceLanguage.English)]
        [InlineData(null, "", InterfaceLanguage.English)]
        [InlineData(null, null, InterfaceLanguage.English)]
        [InlineData("zh", "en-GB", InterfaceLanguage.Chinese)]
        [InlineData("en", "zh-CN", InterfaceLanguage.English)]
        [InlineData("zh", null, InterfaceLanguage.Chinese)]
        [InlineData("en", null, InterfaceLanguage.English)]
        [InlineData("unknown", "zh-CN", InterfaceLanguage.Chinese)]
        [InlineData("unknown", "ja-JP", InterfaceLanguage.English)]
        public void ResolvesSavedChoiceBeforeCulture(string? saved, string? culture, InterfaceLanguage expected)
        {
            Assert.Equal(expected, InterfaceLanguageResolver.Resolve(saved, culture));
        }

        [Fact]
        public void SettingsRoundTripAndReplaceExistingChoice()
        {
            string directory = TemporaryDirectory();
            try
            {
                string path = Path.Combine(directory, "nested", "launcher-settings.json");
                Assert.Null(LauncherSettings.Load(path));
                Assert.True(LauncherSettings.Save(path, InterfaceLanguage.Chinese));
                Assert.Equal("{\"language\":\"zh\"}", File.ReadAllText(path));
                Assert.Equal("zh", LauncherSettings.Load(path));
                Assert.True(LauncherSettings.Save(path, InterfaceLanguage.English));
                Assert.Equal("{\"language\":\"en\"}", File.ReadAllText(path));
                Assert.Equal("en", LauncherSettings.Load(path));
                Assert.Empty(Directory.EnumerateFiles(Path.GetDirectoryName(path)!, "*.tmp"));
            }
            finally { Directory.Delete(directory, true); }
        }

        [Theory]
        [InlineData("not json")]
        [InlineData("{\"language\":\"de\"}")]
        [InlineData("{\"language\":null}")]
        [InlineData("{\"language\":\"en\"")]
        [InlineData("{\"language\":\"en\"} trailing")]
        [InlineData("{}")]
        public void CorruptOrUnknownSettingsAreUnset(string contents)
        {
            string directory = TemporaryDirectory();
            try
            {
                string path = Path.Combine(directory, "launcher-settings.json");
                File.WriteAllText(path, contents);
                Assert.Null(LauncherSettings.Load(path));
            }
            finally { Directory.Delete(directory, true); }
        }

        [Fact]
        public void SettingsAcceptJsonWhitespace()
        {
            string directory = TemporaryDirectory();
            try
            {
                string path = Path.Combine(directory, "launcher-settings.json");
                File.WriteAllText(path, " \n{ \t\"language\" : \"en\" \r\n}\n");
                Assert.Equal("en", LauncherSettings.Load(path));
            }
            finally { Directory.Delete(directory, true); }
        }

        [Fact]
        public void UnreadableSettingsAndFailedSavesDoNotThrow()
        {
            string directory = TemporaryDirectory();
            try
            {
                Assert.Null(LauncherSettings.Load(directory));
                Assert.False(LauncherSettings.Save(directory, InterfaceLanguage.English));
                Assert.Empty(Directory.EnumerateFiles(directory));
            }
            finally { Directory.Delete(directory, true); }
        }

        [Fact]
        public void CopyEntriesAreCompleteAndResolveAtReadTime()
        {
            InterfaceLanguage previous = LauncherText.Language;
            var han = new Regex(@"\p{IsCJKUnifiedIdeographs}");
            try
            {
                foreach (InterfaceLanguage language in new[] { InterfaceLanguage.Chinese, InterfaceLanguage.English })
                {
                    LauncherText.Language = language;
                    foreach (PropertyInfo property in typeof(LauncherText).GetProperties(BindingFlags.Public | BindingFlags.Static)
                        .Where(property => property.PropertyType == typeof(string)))
                    {
                        string value = (string)property.GetValue(null)!;
                        Assert.False(string.IsNullOrWhiteSpace(value), property.Name);
                        if (language == InterfaceLanguage.English && property.Name != nameof(LauncherText.LanguageToggle))
                            Assert.False(han.IsMatch(value), property.Name + " has Han in its English copy");
                    }
                    foreach (MethodInfo method in typeof(LauncherText).GetMethods(BindingFlags.Public | BindingFlags.Static)
                        .Where(method => !method.IsSpecialName && method.ReturnType == typeof(string)))
                    {
                        object[] arguments = method.GetParameters().Select(parameter =>
                            parameter.ParameterType == typeof(int) ? (object)3 : "sample").ToArray();
                        string value = (string)method.Invoke(null, arguments)!;
                        Assert.Contains("sample", value.Replace("3", "sample"));
                        if (language == InterfaceLanguage.English)
                            Assert.False(han.IsMatch(value), method.Name + " has Han in its English copy");
                    }
                }
                LauncherText.Language = InterfaceLanguage.Chinese;
                string chinese = LauncherText.ServiceReady;
                LauncherText.Language = InterfaceLanguage.English;
                Assert.NotEqual(chinese, LauncherText.ServiceReady);
            }
            finally { LauncherText.Language = previous; }
        }

        static string TemporaryDirectory()
        {
            string directory = Path.Combine(Path.GetTempPath(), "aimo-launcher-localization-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(directory);
            return directory;
        }
    }
}
