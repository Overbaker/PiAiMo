// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using AiMo.Common.Canvas;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.GhArchive.Tests
{
    /// <summary>
    /// 多份真实画布的回归守卫。
    ///
    /// 单一小样本会把缺陷藏起来：<c>ParameterData</c> 形态的端口在第一份样本里恰好全是孤立电池，
    /// 于是"只读 <c>param_input</c>"这个漏洞一条测试都碰不到；换到大画布上立刻丢掉 **40%** 的连线，
    /// 而产出仍是一张看起来完好的图。语料库因此必须覆盖不同规模与不同存盘格式。
    /// </summary>
    public class RealSampleCorpusTests
    {
        static readonly string SampleDirectory = RepoLayout.RootPath("TestData", "gh-samples");

        public static IEnumerable<object[]> Corpus => new[]
        {
            // 文件名, 对象数, 连线数
            new object[] { "sample-渐变_区间映射-v2.gh", 110, 55 },
        };

        [Theory]
        [MemberData(nameof(Corpus))]
        public void EveryRealSampleParsesIntoTheExpectedTopology(string fileName, int objects, int wires)
        {
            WireGraphResult result = Build(fileName);

            Assert.Equal(objects, result.Objects.Length);
            Assert.Equal(wires, result.Wires.Length);
            Assert.Equal(WireGraphSource.ArchiveFile, result.Source);
        }

        [Theory]
        [MemberData(nameof(Corpus))]
        public void EndpointsStayClosedOnEveryRealSample(string fileName, int objects, int wires)
        {
            _ = objects;
            _ = wires;
            WireGraphResult result = Build(fileName);
            var ids = new HashSet<Guid>(result.Objects.Select(item => item.Id));

            Assert.All(result.Wires, wire =>
            {
                Assert.Contains(wire.From.ObjectId, ids);
                Assert.Contains(wire.To.ObjectId, ids);
                Assert.NotEqual("", wire.From.PortName);
            });
        }

        /// <summary>
        /// <c>.ghx</c> 是 XML 存盘，GH 写出来**带 UTF-8 BOM**。
        /// 用 <c>Encoding.UTF8.GetString</c> 解码会把 BOM 留在串首，<c>XmlReader</c> 于是在
        /// "Line 1, position 1" 报文件损坏——错得完全不像编码问题。这条守着 BOM 那一步。
        /// </summary>
        [PrivateSampleFact("private-xml-archive.ghx")]
        public void TheXmlArchiveIsReadThroughAPathThatStripsTheByteOrderMark()
        {
            string path = Path.Combine(SampleDirectory, "private-xml-archive.ghx");
            byte[] bytes = File.ReadAllBytes(path);

            Assert.Equal(new byte[] { 0xEF, 0xBB, 0xBF }, bytes.Take(3));
            Assert.Equal(GhArchiveFormat.Xml, GhArchiveReader.DetectFormat(path));
            Assert.NotEmpty(GhWireGraphBuilder.Build(GhArchiveReader.ReadFile(path)).Wires);
        }

        /// <summary>
        /// 归档的两种端口形态都得读。这条直接压在大画布样本上：只读 <c>param_input</c> 时它只剩 857 条连线，
        /// 两种都读才是一千五百多条——差的部分既包括 <c>ParameterData/InputParam</c> 自己的入边，
        /// 也包括那些**来源落在 <c>ParameterData/OutputParam</c> 上、因而被误判成悬空而清掉**的边。
        /// </summary>
        [PrivateSampleFact("private-large-canvas.gh")]
        public void ComponentsThatSerializeTheirPortsUnderParameterDataKeepTheirWires()
        {
            WireGraphResult result = Build("private-large-canvas.gh");

            Assert.True(
                result.Wires.Length > 1500,
                $"Only {result.Wires.Length} wires; the ParameterData port form is likely being skipped again.");
        }

        /// <summary>
        /// 4.8：第三方插件的电池照常出现，连线照常读出。
        ///
        /// 🔴 更要紧的一条：**这台机器没有安装其中任何一个插件**。离线路径读的是文件字节，
        /// 与本机装没装插件无关——`private-plugin-canvas.gh` 里 82 个 RhinoInside.Revit.GH 的对象
        /// 在一台连 Rhino 都没有的 Linux 上照样被完整读出。
        /// 这正是离线 lane 存在的意义：冷启动索引大量 `.gh` 时不可能先把所有插件装齐。
        /// </summary>
        [PrivateSampleFact("private-plugin-canvas.gh")]
        public void ThirdPartyComponentsAppearWithTheirWiresEvenThoughNoPluginIsInstalledHere()
        {
            WireGraphResult result = Build("private-plugin-canvas.gh");

            Guid[] libraries = result.Objects
                .Select(item => item.LibraryId).Where(id => id != Guid.Empty).Distinct().ToArray();
            Assert.Equal(5, libraries.Length);

            var fromPlugins = new HashSet<Guid>(result.Objects
                .Where(item => item.LibraryId != Guid.Empty).Select(item => item.Id));
            Assert.Equal(104, fromPlugins.Count);

            // 插件电池不是只"出现"，它们的连线两端都得在。
            Assert.Contains(result.Wires, wire => fromPlugins.Contains(wire.To.ObjectId));
            Assert.Contains(result.Wires, wire => fromPlugins.Contains(wire.From.ObjectId));

            Assert.DoesNotContain("RhinoCommon", AppDomain.CurrentDomain.GetAssemblies()
                .Select(assembly => assembly.GetName().Name ?? ""));
        }

        /// <summary>
        /// 插件电池大量采用 <c>ParameterData</c> 端口形态（<c>Add Section View</c>、<c>View Crop Region</c>、
        /// <c>Query Elements</c> 等）。只读 <c>param_input</c> 的话，**这些对象的入边会一条不剩** ——
        /// 第三方依赖恰恰是资产清单里最不能出错的部分，因为它决定"这台机器能不能跑这份定义"。
        /// </summary>
        [PrivateSampleFact("private-plugin-canvas.gh")]
        public void PluginComponentsUsingTheParameterDataPortFormKeepTheirInboundWires()
        {
            WireGraphResult result = Build("private-plugin-canvas.gh");

            var fromPlugins = new HashSet<Guid>(result.Objects
                .Where(item => item.LibraryId != Guid.Empty).Select(item => item.Id));

            int inbound = result.Wires.Count(wire => fromPlugins.Contains(wire.To.ObjectId));
            Assert.True(inbound > 100, $"Only {inbound} inbound wires reach plugin components; the ParameterData form is likely being skipped.");
        }

        /// <summary>大画布仍在预算内，因而不该出现省略——超预算时必须是"精确计数 + 显式截断"，不是静默少给。</summary>
        [PrivateSampleFact("private-large-canvas.gh")]
        public void TheLargestSampleStillFitsTheBudgetAndReportsExactTotals()
        {
            WireGraphResult result = Build("private-large-canvas.gh");

            Assert.False(result.Truncated);
            Assert.Equal(result.Objects.Length, result.TotalObjectCount);
            Assert.Equal(result.Wires.Length, result.TotalWireCount);
        }

        static WireGraphResult Build(string fileName)
            => GhWireGraphBuilder.Build(GhArchiveReader.ReadFile(Path.Combine(SampleDirectory, fileName)));

    }
}
