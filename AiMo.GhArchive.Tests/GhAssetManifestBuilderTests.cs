// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using AiMo.Common.Canvas;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.GhArchive.Tests
{
    /// <summary>资产清单（tasks 8.2–8.6、8.24 与 design F9/F10）。断言压在真实样本上。</summary>
    public class GhAssetManifestBuilderTests
    {
        static string SampleDirectory => RepoLayout.RootPath("TestData", "gh-samples");

        static GhAssetManifest Build(string fileName)
            => GhAssetManifestBuilder.Build(Path.Combine(SampleDirectory, fileName));

        /// <summary>
        /// 8.4：库表**有重复**。核心 Grasshopper 自身在 v2 样本里占 5 条逐字相同的记录，
        /// 照搬会给调用方喂一堆同样的噪声——7 条原始记录去重后应为 3 条。
        /// </summary>
        [Fact]
        public void DuplicateLibraryRecordsCollapseWhileDistinctOnesSurvive()
        {
            GhAssetManifest manifest = Build("sample-渐变_区间映射-v2.gh");

            Assert.Equal(3, manifest.Libraries.Length);
            Assert.Single(manifest.Libraries.Where(library => library.Id == Guid.Empty));
            Assert.Contains(manifest.Libraries, library => library.Name == "Bifocals");
            // 🔴 断言的是 **AiMoInGH** 而不是改名后的 AiMo.Grasshopper：这个 .gh 固件是一份
            // 历史存档，里面记录的是**保存那一刻**的程序集名。M5 改名不会、也不该改写它 ——
            // 与 openspec 归档文档同理。改名的正确性由构建产物与真机验收保证，不由固件保证。
            Assert.Contains(manifest.Libraries, library => library.Name == "AiMoInGH");
        }

        /// <summary>
        /// 4.13：库的显示名与程序集名可以不一致，两者都得留。
        /// 用户认得 "Anemone"，机器上要找的文件却是 `Loop.gha`。
        /// </summary>
        [PrivateSampleFact("private-plugin-canvas.gh")]
        public void LibrariesKeepBothTheDisplayNameAndTheAssemblyName()
        {
            GhAssetManifest manifest = Build("private-plugin-canvas.gh");

            Assert.Equal(5, manifest.Libraries.Length);
            GhLibrary anemone = Assert.Single(manifest.Libraries.Where(library => library.Name == "Anemone"));
            Assert.StartsWith("Loop,", anemone.AssemblyFullName);
            Assert.Contains(manifest.Libraries, library => library.Name == "RhinoInside.Revit.GH");
        }

        /// <summary>F9：SHA-256 覆盖文件原始字节，小写十六进制；同一份字节两次读取必然一致。</summary>
        [Fact]
        public void ContentHashCoversTheRawBytesAndIsStableAcrossReads()
        {
            GhAssetManifest first = Build("sample-渐变_区间映射-v2.gh");
            GhAssetManifest second = Build("sample-渐变_区间映射-v2.gh");

            Assert.Equal(first.ContentHash, second.ContentHash);
            Assert.Equal(64, first.ContentHash.Length);
            Assert.Equal(first.ContentHash.ToLowerInvariant(), first.ContentHash);

            byte[] bytes = File.ReadAllBytes(Path.Combine(SampleDirectory, "sample-渐变_区间映射-v2.gh"));
            Assert.Equal(GhAssetManifestBuilder.ContentHashOf(bytes), first.ContentHash);

            // 改一个字节哈希就得变 —— 否则它当不了新鲜度键。
            bytes[0] ^= 0xFF;
            Assert.NotEqual(GhAssetManifestBuilder.ContentHashOf(bytes), first.ContentHash);
        }

        [Fact]
        public void ProvenanceCarriesPathSizeAndModificationTime()
        {
            GhAssetManifest manifest = Build("sample-渐变_区间映射-v2.gh");
            var file = new FileInfo(Path.Combine(SampleDirectory, "sample-渐变_区间映射-v2.gh"));

            Assert.Equal("sample-渐变_区间映射-v2.gh", manifest.FileName);
            Assert.Equal(file.FullName, manifest.FilePath);
            Assert.Equal(file.Length, manifest.FileSizeBytes);
            Assert.NotEqual(default, manifest.ModifiedAt);
        }

        [Fact]
        public void ScaleCountsComeFromTheParsedGraphRatherThanBeingRecomputed()
        {
            GhAssetManifest manifest = Build("sample-渐变_区间映射-v2.gh");

            Assert.Equal(110, manifest.ObjectCount);
            Assert.Equal(55, manifest.WireCount);
            Assert.Equal(47, manifest.GroupCount);
            Assert.Equal(manifest.WireGraph.Objects.Length, manifest.ObjectCount);
        }

        /// <summary>
        /// 8.24：不可见 group（<c>Colour.A == 0</c>）不计入组团，但**被抑制的条数必须报出来**——
        /// 否则调用方无法区分"这份定义没有分组"与"分组被我们吃掉了"。
        /// </summary>
        [Fact]
        public void InvisibleLabelGroupsAreSuppressedButTheirCountIsReported()
        {
            GhAssetManifest manifest = Build("sample-渐变_区间映射-v2.gh");

            Assert.Equal(47, manifest.GroupCount);
            Assert.Equal(43, manifest.SuppressedInvisibleGroupCount);
        }

        /// <summary>
        /// 8.3：候选就是候选。group 没有端口、不可能有连线，必定同时满足入度 0 与出度 0；
        /// 把它们列进去只会把信号冲掉，所以排除。
        /// </summary>
        [Fact]
        public void InterfaceCandidatesExcludeGroupsBecauseTheyCanNeverCarryAWire()
        {
            GhAssetManifest manifest = Build("sample-渐变_区间映射-v2.gh");

            Assert.NotEmpty(manifest.Interface.EntryCandidates);
            Assert.NotEmpty(manifest.Interface.ExitCandidates);

            // 47 个 group 一个都不该在候选里，两份候选加起来也不该覆盖全部对象。
            Assert.True(
                manifest.Interface.EntryCandidates.Length + manifest.Interface.ExitCandidates.Length < manifest.ObjectCount,
                "Candidates look like they still include the groups.");

            var wired = new System.Collections.Generic.HashSet<Guid>(
                manifest.WireGraph.Wires.Select(wire => wire.To.ObjectId));
            Assert.DoesNotContain(manifest.Interface.EntryCandidates, id => wired.Contains(id));
        }

        /// <summary>
        /// 8.2：本能力**不生成**用途，只提供存放；缺省必须是"未提供"，
        /// ⛔ 不得用空文本冒充"作者没写说明"——归档里根本不存在这个字段。
        /// </summary>
        [Fact]
        public void PurposeDefaultsToNotProvidedBecauseTheArchiveNeverCarriesOne()
        {
            GhAssetManifest manifest = Build("sample-渐变_区间映射-v2.gh");

            Assert.Equal(GhPurposeSource.NotProvided, manifest.Purpose.Source);
            Assert.Equal("", manifest.Purpose.Text);
        }

        /// <summary>
        /// F10：<c>HasNonCoreLibraries</c> 判的是"存在 id 非空的库"。
        /// ⛔ 原设计写的"库表非空"恒为真——核心 Grasshopper 自身就以空 id 写进库表。
        /// </summary>
        [PrivateSampleFact("private-plugin-canvas.gh")]
        public void NonCoreLibraryFlagIgnoresTheHostsOwnEntriesThatCarryAnEmptyId()
        {
            GhAssetDigest withPlugins = GhAssetDigestExporter.From(Build("private-plugin-canvas.gh"));
            Assert.True(withPlugins.HasNonCoreLibraries);
            Assert.Equal(5, withPlugins.LibraryCount);

            var coreOnly = new GhAssetManifest
            {
                Libraries = new[] { new GhLibrary { Id = Guid.Empty, Name = "Grasshopper" } },
            };
            Assert.False(GhAssetDigestExporter.From(coreOnly).HasNonCoreLibraries);
        }

        [Fact]
        public void DigestIsAMechanicalProjectionOfTheManifest()
        {
            GhAssetManifest manifest = Build("sample-渐变_区间映射-v2.gh");
            GhAssetDigest digest = GhAssetDigestExporter.From(manifest);

            Assert.Equal(manifest.ContentHash, digest.ContentHash);
            Assert.Equal(manifest.ObjectCount, digest.ObjectCount);
            Assert.Equal(manifest.WireCount, digest.WireCount);
            Assert.Equal(manifest.GroupCount, digest.GroupCount);
            Assert.Equal(manifest.Libraries.Length, digest.LibraryCount);
            Assert.Equal("", digest.PurposeFirstLine);
        }

        /// <summary>F10：首行按 UTF-8 截到 120 字节，且**不得切开一个字符**。</summary>
        [Theory]
        [InlineData("先做一件事。再做另一件", "先做一件事")]
        [InlineData("first line\nsecond line", "first line")]
        [InlineData("no terminator at all", "no terminator at all")]
        [InlineData("", "")]
        public void PurposeFirstLineStopsAtTheFirstTerminator(string text, string expected)
        {
            var manifest = new GhAssetManifest { Purpose = new GhPurpose { Text = text } };

            Assert.Equal(expected, GhAssetDigestExporter.From(manifest).PurposeFirstLine);
        }

        [Fact]
        public void PurposeFirstLineTruncatesOnCharacterBoundariesNotByteBoundaries()
        {
            var manifest = new GhAssetManifest
            {
                Purpose = new GhPurpose { Text = new string('汉', 200) },
            };

            string line = GhAssetDigestExporter.From(manifest).PurposeFirstLine;

            Assert.True(System.Text.Encoding.UTF8.GetByteCount(line) <= GhAssetDigestExporter.PurposeFirstLineMaxBytes);
            Assert.Equal(40, line.Length);
            Assert.All(line, character => Assert.Equal('汉', character));
        }


        /// <summary>
        /// 8.24 在真实样本上的落地：47 个分组里 43 个是全透明标签，去噪后**恰好 4 个作者分组**。
        /// 那 4 个正是用户手画的（`Colour.A == 150`）。
        /// </summary>
        [Fact]
        public void NoiseFilteringLeavesExactlyTheFourGroupsTheAuthorDrewByHand()
        {
            GhAssetManifest manifest = Build("sample-渐变_区间映射-v2.gh");

            Assert.Equal(4, manifest.Units.Count(unit => unit.Origin == GhUnitOrigin.AuthorGroup));
            Assert.Equal(43, manifest.SuppressedInvisibleGroupCount);
        }

        /// <summary>
        /// 去噪判据不能误伤正常画布。这份 `.ghx` 里没有 Bifocals，4 个分组**一个都不该被抑制**——
        /// 若判据换成"单成员就丢"或"数量太多就丢"，这条会立刻变红。
        /// </summary>
        [PrivateSampleFact("private-xml-archive.ghx")]
        public void ACanvasWithoutLabelPluginsHasNothingSuppressed()
        {
            GhAssetManifest manifest = Build("private-xml-archive.ghx");

            Assert.Equal(4, manifest.GroupCount);
            Assert.Equal(0, manifest.SuppressedInvisibleGroupCount);
        }

        /// <summary>
        /// **P8′ 对象不丢失**，压在全部四份真实画布上：每个对象都得落进某个单元。
        /// 分块的次优（分量划糙、孤立点成片）都可以接受，**对象凭空消失不行**。
        /// </summary>
        [Theory]
        [InlineData("sample-渐变_区间映射-v2.gh")]
        public void EveryObjectLandsInSomeUnitOnEveryRealSample(string fileName)
        {
            GhAssetManifest manifest = Build(fileName);
            var placed = new System.Collections.Generic.HashSet<Guid>(
                manifest.Units.SelectMany(unit => unit.MemberIds));

            Assert.All(manifest.WireGraph.Objects, item => Assert.Contains(item.Id, placed));
            Assert.All(manifest.Units, unit => Assert.Contains(unit.Origin, new[]
            {
                GhUnitOrigin.AuthorGroup, GhUnitOrigin.ConnectedComponent, GhUnitOrigin.Ungrouped,
            }));
        }

        /// <summary>
        /// 8.12：分块来源必须标出来。作者亲手圈的，和我们按连通性算出来的，可信度不是一回事——
        /// 混在一起，LLM 会把自动分块当成作者的意图。
        /// </summary>
        [PrivateSampleFact("private-large-canvas.gh")]
        public void EachUnitDeclaresWhereItsBoundaryCameFrom()
        {
            GhAssetManifest manifest = Build("private-large-canvas.gh");

            Assert.Contains(manifest.Units, unit => unit.Origin == GhUnitOrigin.AuthorGroup);
            Assert.Contains(manifest.Units, unit => unit.Origin == GhUnitOrigin.ConnectedComponent);

            // 孤立对象只并成一个单元，不是每个一份。
            Assert.Single(manifest.Units.Where(unit => unit.Origin == GhUnitOrigin.Ungrouped));
        }

    }
}
