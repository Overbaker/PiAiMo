// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using System.Threading;
using AiMo.Common.Canvas;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using Newtonsoft.Json.Linq;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.GhArchive.Tests
{
    /// <summary>两个 <c>Host</c> scope 离线操作（tasks 4.9、design F1/F4/F5）。</summary>
    public class GhArchiveOperationsTests
    {
        static string SampleDirectory => RepoLayout.RootPath("TestData", "gh-samples");

        static OperationCatalog<GhArchiveOperationContext> Catalog()
        {
            var catalog = new OperationCatalog<GhArchiveOperationContext>();
            new GhArchiveOperations().RegisterInto(catalog);
            return catalog;
        }

        static GhArchiveOperationContext Context(CancellationToken cancellation = default)
            => new GhArchiveOperationContext(Guid.NewGuid(), cancellation);

        /// <summary>gh_scan_gh_folder is 1.1.0 since host-integration 9.1 (Recursive became optional).</summary>
        internal static string VersionOf(string name) => name == "gh_scan_gh_folder" ? "1.1.0" : "1.0.0";

        static object Invoke(string name, JObject parameters, CancellationToken cancellation = default)
            => Catalog().Prepare(name, VersionOf(name), parameters).Invoke(Context(cancellation));

        [Fact]
        public void BothOperationsRegisterUnderTheHostScopeAsReadOnly()
        {
            CapabilityCatalog described = Catalog().Describe();

            Assert.Equal(2, described.Operations.Length);
            Assert.All(described.Operations, operation =>
            {
                Assert.Equal(TargetScope.Host, operation.Scope);
                Assert.Equal(OperationMutability.ReadOnly, operation.Mutability);
                Assert.Equal(VersionOf(operation.Name), operation.Version);
            });
            Assert.Equal(
                new[] { "gh_read_gh_file", "gh_scan_gh_folder" },
                described.Operations.Select(operation => operation.Name).OrderBy(name => name, StringComparer.Ordinal));
        }

        [Fact]
        public void ReadingOneFileReturnsTheFullManifest()
        {
            var manifest = Assert.IsType<GhAssetManifest>(Invoke(
                "gh_read_gh_file",
                new JObject { ["FilePath"] = Path.Combine(SampleDirectory, "sample-渐变_区间映射-v2.gh") }));

            Assert.Equal(110, manifest.ObjectCount);
            Assert.Equal(55, manifest.WireCount);
            Assert.Equal(3, manifest.Libraries.Length);
            Assert.NotEmpty(manifest.WireGraph.Wires);
        }

        [PrivateSampleFact("private-large-canvas.gh")]
        public void ScanningTheFolderReturnsOneDigestPerArchiveIncludingTheXmlOne()
        {
            var page = Assert.IsType<GhArchiveOperations.GhAssetDigestPage>(Invoke(
                "gh_scan_gh_folder",
                new JObject { ["FolderPath"] = SampleDirectory, ["Recursive"] = false }));

            // 目录里有 5 份归档（含一份 .ghx 与一份旧版样本）。
            Assert.Equal(5, page.TotalCount);
            Assert.Empty(page.UnreadableFiles);
            Assert.Contains(page.Assets, digest => digest.FileName.EndsWith(".ghx", StringComparison.Ordinal));

            // L0 是机械导出的：摘要里的计数必须与完整清单一致。
            GhAssetDigest large = Assert.Single(page.Assets.Where(digest => digest.FileName == "private-large-canvas.gh"));
            Assert.Equal(2490, large.ObjectCount);
            Assert.True(large.HasNonCoreLibraries);
        }

        /// <summary>
        /// F5：路径不合法必须是 <c>InvalidOperationParameters</c>，而且拒绝发生在**绑定阶段** ——
        /// 也就是碰文件系统之前。放进 handler 里校验的话，<c>OperationHost</c> 会把它记成
        /// <c>OperationExecutionFailed</c>，调用方于是分不清该改参数还是该重试。
        /// </summary>
        [Theory]
        [InlineData("relative/path.gh")]
        [InlineData("wrong-extension.txt")]
        [InlineData("absent-but-well-formed.gh")]
        [InlineData("")]
        public void BadPathsAreRejectedDuringBindingWithTheParameterErrorCode(string filePath)
        {
            // 绝对路径按平台构造：Windows 上 /tmp/x 不是完全限定路径，会在形状检查就被拒。
            if (filePath.Length > 0 && !filePath.Contains('/')) filePath = Path.Combine(Path.GetTempPath(), filePath);

            var failure = Assert.Throws<OperationLookupException>(
                () => Catalog().Prepare("gh_read_gh_file", "1.0.0", new JObject { ["FilePath"] = filePath }));

            Assert.Equal("InvalidOperationParameters", failure.Code);
        }

        [Fact]
        public void BadFolderPathsAreRejectedTheSameWay()
        {
            var failure = Assert.Throws<OperationLookupException>(
                () => Catalog().Prepare("gh_scan_gh_folder", VersionOf("gh_scan_gh_folder"), new JObject { ["FolderPath"] = "relative/dir" }));

            Assert.Equal("InvalidOperationParameters", failure.Code);
        }

        /// <summary>
        /// 一个目录可能有几百份文件，取消必须在**每一份之间**都生效，
        /// 否则"取消"要等到整轮扫完才被看见。递归那一路同样要成立 ——
        /// 它走的是 <c>SearchOption.AllDirectories</c>，也就是遍历可能任意长的那一路。
        ///
        /// ⚠️ **这条不区分新旧实现**：预取消的令牌在两种写法下都会抛。
        /// 真正的改进是「取消在**遍历树的过程中**就生效，而不是等整棵树枚举并排序完」，
        /// 而那一点没有不依赖计时的观测方式（<c>Directory.EnumerateFiles</c> 是静态的，
        /// 不注入就无法观察它推进到哪一步）。所以这条是回归守卫，不是新行为的证明；
        /// 新行为由代码形状保证，缺口已登记在 change 的 tasks 里。
        /// </summary>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public void ScanningHonoursCancellationBetweenFiles(bool recursive)
        {
            using var cancelled = new CancellationTokenSource();
            cancelled.Cancel();

            Assert.Throws<OperationCanceledException>(() => Invoke(
                "gh_scan_gh_folder",
                new JObject { ["FolderPath"] = SampleDirectory, ["Recursive"] = recursive },
                cancelled.Token));
        }

        /// <summary>
        /// 读不动的文件要**列出来**，不能从结果里悄悄消失 ——
        /// "少一份"和"读不了一份"，对"这个目录里有什么"是两个完全不同的答案。
        /// </summary>
        [Fact]
        public void UnreadableArchivesAreListedRatherThanSilentlyOmitted()
        {
            string scratch = Path.Combine(Path.GetTempPath(), "aimo-scan-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(scratch);
            try
            {
                File.Copy(Path.Combine(SampleDirectory, "sample-渐变_区间映射-v2.gh"), Path.Combine(scratch, "good.gh"));
                File.WriteAllBytes(Path.Combine(scratch, "broken.gh"), new byte[] { 1, 2, 3, 4 });

                var page = Assert.IsType<GhArchiveOperations.GhAssetDigestPage>(Invoke(
                    "gh_scan_gh_folder", new JObject { ["FolderPath"] = scratch }));

                Assert.Equal(1, page.TotalCount);
                Assert.Equal(new[] { "broken.gh" }, page.UnreadableFiles);
            }
            finally
            {
                Directory.Delete(scratch, recursive: true);
            }
        }

        [Fact]
        public void RecursiveScanReachesNestedDirectories()
        {
            string scratch = Path.Combine(Path.GetTempPath(), "aimo-scan-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(Path.Combine(scratch, "nested"));
            try
            {
                File.Copy(
                    Path.Combine(SampleDirectory, "sample-渐变_区间映射-v2.gh"),
                    Path.Combine(scratch, "nested", "deep.gh"));

                var shallow = Assert.IsType<GhArchiveOperations.GhAssetDigestPage>(Invoke(
                    "gh_scan_gh_folder", new JObject { ["FolderPath"] = scratch, ["Recursive"] = false }));
                var deep = Assert.IsType<GhArchiveOperations.GhAssetDigestPage>(Invoke(
                    "gh_scan_gh_folder", new JObject { ["FolderPath"] = scratch, ["Recursive"] = true }));

                Assert.Equal(0, shallow.TotalCount);
                Assert.Equal(1, deep.TotalCount);
            }
            finally
            {
                Directory.Delete(scratch, recursive: true);
            }
        }

        /// <summary>schema 是能力自描述的一部分；参数名写错在调用方那侧只会表现为"这个参数没生效"。</summary>
        [Fact]
        public void ParameterNamesAreCarriedInTheDeclaredSchema()
        {
            OperationDescriptor[] operations = Catalog().Describe().Operations;

            // schema 用 PascalCase(OperationSchema 直接取 property.Name)。
            // ⚠ Newtonsoft 反序列化大小写不敏感,所以传 camelCase 也能绑上 —— 但那是"碰巧能工作",
            // 调用方应当照 schema 声明的名字来,这条守住二者不漂移。
            Assert.Contains("FilePath",
                operations.Single(operation => operation.Name == "gh_read_gh_file").ParameterSchema);
            Assert.Contains("FolderPath",
                operations.Single(operation => operation.Name == "gh_scan_gh_folder").ParameterSchema);
            Assert.Contains("Recursive",
                operations.Single(operation => operation.Name == "gh_scan_gh_folder").ParameterSchema);
        }

    }
}
