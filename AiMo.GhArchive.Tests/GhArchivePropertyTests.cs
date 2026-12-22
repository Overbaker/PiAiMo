// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using AiMo.Common.Canvas;
using AiMo.Common.Operations;
using AiMo.Common.Transport;
using CsCheck;
using Newtonsoft.Json.Linq;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.GhArchive.Tests
{
    /// <summary>
    /// 离线归档的性质测试（change 的 design 第四节 P6–P8、P10）。
    ///
    /// 这几条盯的都是「换一组输入就不成立」的那类性质：校验顺序、预算上界、遍历顺序无关性、
    /// 取消不留半成品。举例测试挡不住它们 —— 每一条都只在某些输入上才会破。
    /// </summary>
    public class GhArchivePropertyTests
    {
        static string SampleDirectory => RepoLayout.RootPath("TestData", "gh-samples");

        static OperationCatalog<GhArchiveOperationContext> Catalog()
        {
            var catalog = new OperationCatalog<GhArchiveOperationContext>();
            new GhArchiveOperations().RegisterInto(catalog);
            return catalog;
        }

        static object Invoke(string name, JObject parameters, CancellationToken cancellation = default)
            => Catalog().Prepare(name, GhArchiveOperationsTests.VersionOf(name), parameters)
                        .Invoke(new GhArchiveOperationContext(Guid.NewGuid(), cancellation));

        static string SampleFile => Directory.EnumerateFiles(SampleDirectory, "*.gh").OrderBy(p => p, StringComparer.Ordinal).First();

        /// <summary>
        /// **P6**：取消不产出部分 payload。
        ///
        /// 半份结果比没有结果坏得多：调用方无从分辨「这个目录只有三份」与「扫到第三份被打断」。
        /// 在随机时点取消（含尚未开始、遍历中、逐份解析中），终态必须是取消，而不是一份短结果。
        /// </summary>
        [Fact]
        public void P6_CancellationNeverYieldsAPartialResult()
        {
            Gen.Int[0, 40].Sample(delayMs =>
            {
                using var cancellation = new CancellationTokenSource();
                if (delayMs == 0) { cancellation.Cancel(); } else { cancellation.CancelAfter(delayMs); }

                try
                {
                    var page = (GhArchiveOperations.GhAssetDigestPage)Invoke(
                        "gh_scan_gh_folder",
                        new JObject { ["FolderPath"] = SampleDirectory, ["Recursive"] = true },
                        cancellation.Token);

                    // 没被取消到:那就必须是**完整**结果,不能是被截断的一半。
                    Assert.Equal(page.Assets.Length, page.TotalCount);
                }
                catch (OperationCanceledException)
                {
                    // 取消赢了:没有任何 payload 被交出去,这正是要的。
                }
            }, iter: 40);
        }

        /// <summary>
        /// **P7**：路径校验顺序恒定 —— 后缀先于存在性。
        ///
        /// 顺序本身就是契约：后缀不对的路径必须在**碰文件系统之前**被拒。
        /// 反过来的话，一个探测性的调用就能拿存在性当侧信道。
        /// 四象限（后缀对错 × 是否存在）全覆盖，且断言错后缀那两格给的是同一句"后缀"错误。
        /// </summary>
        [Fact]
        public void P7_ExtensionIsCheckedBeforeExistence()
        {
            string existing = SampleFile;
            string existingWrongSuffix = Path.Combine(RepoLayout.Root, "AiMo.sln");
            Assert.True(File.Exists(existingWrongSuffix));

            Gen.String[1, 10].Sample(stem =>
            {
                string safeStem = new string(stem.Where(char.IsLetterOrDigit).ToArray());
                if (safeStem.Length == 0) safeStem = "x";

                string absentRightSuffix = Path.Combine(SampleDirectory, safeStem + "-absent.gh");
                string absentWrongSuffix = Path.Combine(SampleDirectory, safeStem + "-absent.txt");

                // ① 对后缀 + 存在 -> 通过校验
                Assert.Equal(Path.GetFullPath(existing), GhArchivePath.Validate(existing));

                // ② 对后缀 + 不存在 -> 报"不存在"
                ArgumentException missing = Assert.Throws<ArgumentException>(() => GhArchivePath.Validate(absentRightSuffix));
                Assert.Contains("does not exist", missing.Message, StringComparison.Ordinal);

                // ③④ 错后缀 -> 无论存不存在,都必须是**同一句**后缀错误
                foreach (string wrong in new[] { existingWrongSuffix, absentWrongSuffix })
                {
                    ArgumentException bad = Assert.Throws<ArgumentException>(() => GhArchivePath.Validate(wrong));
                    Assert.Contains("extension must be one of", bad.Message, StringComparison.Ordinal);
                    Assert.DoesNotContain("does not exist", bad.Message, StringComparison.Ordinal);
                }
            }, iter: 25);
        }

        /// <summary>
        /// **P8**：预算是硬上界，且超限时省略必须被**说出来**。
        ///
        /// 测量边界与实现一致：`ControlJson.Serialize(result)` 的 UTF-8 字节数，不含协议信封。
        /// 只断言"没超"是不够的 —— 一个把结果全丢掉的实现也满足它。所以同时断言：
        /// 未截断时计数与实际条目数相符，截断时**完整计数仍在**（否则"因预算省略"会被读成"本来就没有"）。
        /// </summary>
        [Fact]
        public void P8_BudgetsAreHardUpperBoundsAndOmissionIsDeclared()
        {
            foreach (bool recursive in new[] { false, true })
            {
                var page = (GhArchiveOperations.GhAssetDigestPage)Invoke(
                    "gh_scan_gh_folder",
                    new JObject { ["FolderPath"] = SampleDirectory, ["Recursive"] = recursive });

                int bytes = Encoding.UTF8.GetByteCount(ControlJson.Serialize(page));
                Assert.True(bytes <= GhArchiveOperations.ScanBudgetBytes,
                    $"scan payload {bytes} B exceeds the {GhArchiveOperations.ScanBudgetBytes} B budget");

                if (page.Truncated) { Assert.True(page.TotalCount > page.Assets.Length); }
                else { Assert.Equal(page.TotalCount, page.Assets.Length); }
            }

            var manifest = (GhAssetManifest)Invoke(
                "gh_read_gh_file", new JObject { ["FilePath"] = SampleFile });

            int manifestBytes = Encoding.UTF8.GetByteCount(ControlJson.Serialize(manifest));
            Assert.True(manifestBytes <= GhArchiveOperations.ReadBudgetBytes,
                $"manifest payload {manifestBytes} B exceeds the {GhArchiveOperations.ReadBudgetBytes} B budget");

            // 连线图截断时,总数必须保留 —— 否则调用方会把"省略了"读成"画布上就这些"。
            if (manifest.WireGraph != null && manifest.WireGraph.Truncated)
            {
                Assert.True(manifest.WireGraph.TotalObjectCount >= manifest.WireGraph.Objects.Length);
                Assert.True(manifest.WireGraph.TotalWireCount >= manifest.WireGraph.Wires.Length);
            }
        }

        /// <summary>
        /// **P10**：扫描可交换 —— 文件系统给出的枚举顺序不影响结果。
        ///
        /// 实现里靠 ordinal 排序拿到确定性；这条从外部证明它。做法是把同一组文件以随机顺序
        /// 拷进临时目录（创建顺序会影响某些文件系统的枚举顺序），断言结果集恒等。
        /// </summary>
        [Fact]
        public void P10_ScanResultIsIndependentOfEnumerationOrder()
        {
            string[] sources = Directory.EnumerateFiles(SampleDirectory, "*.gh")
                .OrderBy(p => p, StringComparer.Ordinal).ToArray();
            Assert.True(sources.Length >= 2, "need at least two samples to permute");

            string[]? baseline = null;

            Gen.Int[0, 1000].Sample(seed =>
            {
                string scratch = Path.Combine(Path.GetTempPath(), "aimo-p10-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(scratch);
                try
                {
                    var rng = new Random(seed);
                    foreach (string src in sources.OrderBy(_ => rng.Next()))
                    {
                        File.Copy(src, Path.Combine(scratch, Path.GetFileName(src)));
                    }

                    var page = (GhArchiveOperations.GhAssetDigestPage)Invoke(
                        "gh_scan_gh_folder", new JObject { ["FolderPath"] = scratch, ["Recursive"] = false });

                    string[] shape = page.Assets
                        .Select(a => a.FileName + "|" + a.ContentHash + "|" + a.ObjectCount + "|" + a.WireCount)
                        .ToArray();

                    baseline ??= shape;
                    Assert.Equal(baseline, shape);
                }
                finally
                {
                    Directory.Delete(scratch, recursive: true);
                }
            }, iter: 8);
        }
    }
}
