// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using Xunit;

namespace AiMo.Common.Tests
{
    public class LauncherLocalizationGuardTests
    {
        [Fact]
        public void LauncherSourcesContainNoHardcodedHan()
        {
            DirectoryInfo? directory = new DirectoryInfo(AppContext.BaseDirectory);
            while (directory != null && !File.Exists(Path.Combine(directory.FullName, "AiMo.sln")))
                directory = directory.Parent;
            Assert.NotNull(directory);
            string launcher = Path.Combine(directory!.FullName, "AiMo.Launcher");
            string[] files = Directory.EnumerateFiles(launcher, "*", SearchOption.AllDirectories)
                .Where(path => Path.GetExtension(path) is ".cs" or ".xaml").ToArray();
            Assert.NotEmpty(files);
            var han = new Regex(@"\p{IsCJKUnifiedIdeographs}");
            string[] violations = files.Where(path => han.IsMatch(File.ReadAllText(path)))
                .Select(path => Path.GetRelativePath(directory.FullName, path)).ToArray();
            Assert.True(violations.Length == 0,
                "Move Launcher copy into LauncherText and translate comments: " + string.Join(", ", violations));
        }
    }
}
