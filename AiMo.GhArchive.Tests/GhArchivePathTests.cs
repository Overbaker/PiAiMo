// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.GhArchive.Tests
{
    /// <summary>
    /// 路径参数 fail-closed（tasks 4.5）。
    ///
    /// 这些参数由 agent 填，因此校验的**顺序**也是契约：拒绝必须发生在触达文件系统之前。
    /// </summary>
    public class GhArchivePathTests
    {
        static string SampleDirectory => RepoLayout.RootPath("TestData", "gh-samples");

        /// <summary>
        /// ⚠ 断言必须压到**拒绝理由**上，不能只断言"抛了 <c>ArgumentException</c>"。
        /// 相对路径在跳过形状检查后仍会因"文件不存在"而抛同一个异常类型 ——
        /// 只看类型的话，把形状检查整个删掉这批测试照样全绿（已用突变证实）。
        /// </summary>
        [Theory]
        [InlineData("")]
        [InlineData("   ")]
        public void EmptyPathsAreRejectedForBeingEmpty(string path)
        {
            Assert.Contains("must not be empty",
                Assert.Throws<ArgumentException>(() => GhArchivePath.Validate(path)).Message,
                StringComparison.OrdinalIgnoreCase);
        }

        [Theory]
        [InlineData("relative/path.gh")]
        [InlineData("./also-relative.gh")]
        public void RelativePathsAreRejectedForNotBeingFullyQualified(string path)
        {
            Assert.Contains("fully qualified",
                Assert.Throws<ArgumentException>(() => GhArchivePath.Validate(path)).Message,
                StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// ⚠ 路径必须**按平台构造**，不能硬编码 <c>/tmp/...</c>：
        /// 在 Windows 上 <c>/tmp/x.txt</c> 不是完全限定路径（那里要 <c>C:\</c> 或 <c>\\server\</c>），
        /// 于是它会先撞上形状检查，这几条断言就测不到扩展名那一步了。
        /// </summary>
        [Theory]
        [InlineData("definitely-not-here.txt")]
        [InlineData("definitely-not-here.ghz")]
        [InlineData("definitely-not-here")]
        public void ExtensionsOutsideTheAllowListAreRejectedForTheirExtension(string fileName)
        {
            string path = Path.Combine(Path.GetTempPath(), fileName);

            Assert.Contains("extension",
                Assert.Throws<ArgumentException>(() => GhArchivePath.Validate(path)).Message,
                StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// 顺序断言：路径既不存在、扩展名也不对时，报的必须是**扩展名**。
        /// 反过来说明扩展名先判——否则拒绝一个 <c>/etc/shadow</c> 之前，已经去问过文件系统了。
        /// </summary>
        [Fact]
        public void TheExtensionIsCheckedBeforeAnythingTouchesTheFileSystem()
        {
            var failure = Assert.Throws<ArgumentException>(
                () => GhArchivePath.Validate(Path.Combine(Path.GetTempPath(), "neither-exists-nor-valid.txt")));

            Assert.Contains("extension", failure.Message, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("does not exist", failure.Message, StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>扩展名对但文件不在，才轮到存在性这条。</summary>
        [Fact]
        public void AMissingFileWithAValidExtensionIsRejectedForBeingMissing()
        {
            var failure = Assert.Throws<ArgumentException>(
                () => GhArchivePath.Validate(Path.Combine(Path.GetTempPath(), "valid-extension-but-absent.gh")));

            Assert.Contains("does not exist", failure.Message, StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// 一个**真实存在**但扩展名不对的文件同样被拒。
        /// 这条比用不存在的路径更有力：它证明拒绝理由是扩展名，而不是"碰巧找不到"。
        /// </summary>
        [Fact]
        public void AnExistingFileWithTheWrongExtensionIsStillRejected()
        {
            string existing = Path.Combine(RepoLayout.Root, "AiMo.sln");
            Assert.True(File.Exists(existing));

            Assert.Contains("extension",
                Assert.Throws<ArgumentException>(() => GhArchivePath.Validate(existing)).Message,
                StringComparison.OrdinalIgnoreCase);
        }

        [Fact]
        public void ValidPathsComeBackNormalisedSoLaterReadsHitTheSameFile()
        {
            string direct = Path.Combine(SampleDirectory, "sample-渐变_区间映射-v2.gh");
            string roundabout = Path.Combine(SampleDirectory, "..", "gh-samples", "sample-渐变_区间映射-v2.gh");

            Assert.Equal(direct, GhArchivePath.Validate(direct));
            Assert.Equal(direct, GhArchivePath.Validate(roundabout));
        }

        [Theory]
        [InlineData(".gh")]
        [InlineData(".ghx")]
        [InlineData(".GH")]
        [InlineData(".GhX")]
        public void TheAllowListIsCaseInsensitive(string extension)
        {
            string path = Path.Combine(SampleDirectory, "sample-渐变_区间映射-v2.gh");
            string retargeted = Path.ChangeExtension(path, extension);

            // 文件本身只有 .gh 一份，因而大小写变体会走到"不存在"而不是"扩展名不合法"。
            ArgumentException failure = Record.Exception(() => GhArchivePath.Validate(retargeted)) as ArgumentException
                ?? new ArgumentException("does not exist");
            Assert.DoesNotContain("extension", failure.Message, StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// 校验必须钉在读取入口上，而不是只钉在操作层。只要存在一条不经校验就能读文件的路径，
        /// 它迟早会被当成"更直接的入口"用上，fail-closed 就名存实亡。
        /// </summary>
        [Fact]
        public void TheReaderItselfRefusesPathsThatFailValidation()
        {
            Assert.Throws<ArgumentException>(() => GhArchiveReader.ReadFile("relative.gh"));
            Assert.Throws<ArgumentException>(() => GhArchiveReader.ReadFile(Path.Combine(RepoLayout.Root, "AiMo.sln")));
        }

        [Fact]
        public void FolderValidationRejectsRelativeAndMissingDirectories()
        {
            Assert.Contains("fully qualified",
                Assert.Throws<ArgumentException>(() => GhArchivePath.ValidateFolder("relative/dir")).Message,
                StringComparison.OrdinalIgnoreCase);
            Assert.Contains("does not exist",
                Assert.Throws<ArgumentException>(
                    () => GhArchivePath.ValidateFolder(Path.Combine(Path.GetTempPath(), "no-such-directory-here"))).Message,
                StringComparison.OrdinalIgnoreCase);
            Assert.Equal(SampleDirectory, GhArchivePath.ValidateFolder(SampleDirectory));
        }

    }
}
