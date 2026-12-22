// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using AiMo.Common.Installation;
using Xunit;

namespace AiMo.Common.Tests
{
    public class SetupInstallOptionsTests
    {
        private static readonly string[] Positional = { "install", @"C:\p", @"C:\AiMoOutput", @"C:\u.exe", "1.2.3.4" };

        [Fact]
        public void Parse_WithoutOptions_KeepsPositionalArgumentsAndNoChoice()
        {
            var options = SetupInstallOptions.Parse(Positional);
            Assert.Equal(Positional, options.Arguments);
            Assert.Null(options.Progress);
            Assert.Null(options.Output);
            Assert.Null(options.AllowedDrives);
        }

        [Fact]
        public void Parse_WithOptions_SeparatesThemAndNormalizesDrives()
        {
            var options = SetupInstallOptions.Parse(new[] { "install", @"C:\p", @"C:\AiMoOutput", @"C:\u.exe", "1.2.3.4",
                "--progress", @"C:\t\progress.txt", "--allowed-drives", "d, c,E,d", "--output", @"C:\t\out.txt" });
            Assert.Equal(Positional, options.Arguments);
            Assert.Equal(@"C:\t\progress.txt", options.Progress);
            Assert.Equal(@"C:\t\out.txt", options.Output);
            Assert.Equal("d, c,E,d", options.AllowedDrives);
            Assert.Equal("D,C,E", SetupInstallOptions.NormalizeDrives(options.AllowedDrives!));
        }

        [Theory]
        [InlineData("")]
        [InlineData("C;D")]
        [InlineData("CD")]
        [InlineData("C,")]
        [InlineData(@"\\server")]
        public void NormalizeDrives_Invalid_ReturnsNull(string value) => Assert.Null(SetupInstallOptions.NormalizeDrives(value));

        [Fact]
        public void Parse_UnknownOption_Throws()
        {
            Assert.Throws<ArgumentException>(() => SetupInstallOptions.Parse(new[] { "install", "a", "b", "c", "d", "--unknown", "x" }));
        }

        [Fact]
        public void Parse_MissingValueOrDuplicate_Throws()
        {
            Assert.Throws<ArgumentException>(() => SetupInstallOptions.Parse(new[] { "install", "a", "b", "c", "d", "--progress" }));
            Assert.Throws<ArgumentException>(() => SetupInstallOptions.Parse(new[] { "install", "a", "b", "c", "d", "--progress", "x", "--progress", "y" }));
        }

        [Fact]
        public void Progress_MapsTicksIntoPhaseRangeAndWritesOneLine()
        {
            Assert.Equal(15, SetupProgress.Percent(15, 45, 0, 100));
            Assert.Equal(30, SetupProgress.Percent(15, 45, 50, 100));
            Assert.Equal(45, SetupProgress.Percent(15, 45, 500, 100));
            Assert.Equal(60, SetupProgress.Percent(60, 70, 0, 0));
            string file = Path.Combine(Path.GetTempPath(), "aimo-progress-" + Guid.NewGuid().ToString("N") + ".txt");
            try
            {
                SetupProgress.Start(file);
                SetupProgress.Phase("copy", 15, 45, 4);
                Assert.Equal("15 copy", File.ReadAllText(file));
                SetupProgress.Tick(); SetupProgress.Tick();
                Assert.Equal("30 copy", File.ReadAllText(file));
                SetupProgress.Stop();
                SetupProgress.Tick();
                Assert.Equal("30 copy", File.ReadAllText(file));
            }
            finally { SetupProgress.Stop(); File.Delete(file); }
        }

        [Fact]
        public void BestEffortWriter_SwallowsSinkFailures()
        {
            var writer = new BestEffortWriter(new FailingWriter());
            writer.WriteLine("committed");
            writer.Write('x');
            writer.Flush();
        }

        private sealed class FailingWriter : TextWriter
        {
            public override System.Text.Encoding Encoding => System.Text.Encoding.Unicode;
            public override void Write(char value) => throw new IOException("disk full");
            public override void Write(string? value) => throw new IOException("disk full");
            public override void Flush() => throw new IOException("disk full");
        }
    }
}
