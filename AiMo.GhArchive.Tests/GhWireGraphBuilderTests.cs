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
    /// chunk 树 → DTO 映射（tasks 4.4、4.6、4.7）。
    ///
    /// 断言全部压在 Boss 那份真实 <c>.gh</c> 上。随机图能证明纯核的普遍性质，
    /// 却证明不了"归档的这个字段确实在这个位置"——那只有真文件能。
    /// </summary>
    public class GhWireGraphBuilderTests
    {
        static readonly string RepoRoot = RepoLayout.Root;

        static string SamplePath => RepoLayout.RootPath("TestData", "gh-samples", "sample-渐变_区间映射-v2.gh");

        static WireGraphResult BuildFromSample()
            => GhWireGraphBuilder.Build(GhArchiveReader.ReadFile(SamplePath));

        [Fact]
        public void TheWholeOfflinePathRunsWithoutRhinoAndYieldsTheDocumentsObjectsAndWires()
        {
            WireGraphResult result = BuildFromSample();

            Assert.Equal(WireGraphSource.ArchiveFile, result.Source);
            Assert.Equal(110, result.Objects.Length);
            Assert.Equal(110, result.TotalObjectCount);
            Assert.Equal(55, result.Wires.Length);
            Assert.False(result.Truncated);

            // 4.7 的核心：整条离线路径跑完，两个宿主程序集一个都没被拉起来。
            string[] loaded = AppDomain.CurrentDomain.GetAssemblies()
                .Select(assembly => assembly.GetName().Name ?? "").ToArray();
            Assert.DoesNotContain("RhinoCommon", loaded);
            Assert.DoesNotContain("Grasshopper", loaded);
        }

        /// <summary>
        /// P2 在真实数据上的落地：端点必须闭合。
        /// 样本里有 2 条边的来源在文档里根本不存在（与 group 的 8 个悬空成员同类），
        /// 它们由预算层的悬空清理摘掉，因而**不计入** <see cref="WireGraphResult.TotalWireCount"/> ——
        /// 那不是"因预算被省略的连线"，是根本表达不出拓扑的输入。
        /// </summary>
        [Fact]
        public void EveryEndpointResolvesToAnObjectThatIsActuallyInTheResult()
        {
            WireGraphResult result = BuildFromSample();
            var ids = new HashSet<Guid>(result.Objects.Select(item => item.Id));

            Assert.All(result.Wires, wire =>
            {
                Assert.Contains(wire.From.ObjectId, ids);
                Assert.Contains(wire.To.ObjectId, ids);
            });
            Assert.Equal(result.Wires.Length, result.TotalWireCount);
        }

        /// <summary>
        /// 归档的 <c>Source</c> 只写源端口的 id，不写名字。这条守着那张 id → 名字的映射表：
        /// 少了它端口名会静默变成空串，而连线数一条不少，从结果上看不出任何异常。
        /// </summary>
        [Fact]
        public void SourceEndpointsCarryThePortNameAndNotJustTheObjectIdentity()
        {
            WireGraphResult result = BuildFromSample();

            Assert.All(result.Wires, wire =>
            {
                Assert.NotEqual("", wire.From.PortName);
                Assert.NotEqual("", wire.To.PortName);
            });

            // 滑杆没有 param_output 子块，它自己就是那个源端口——名字取自对象本身。
            Assert.Contains(result.Wires, wire => wire.From.PortName == "Number Slider");

            // 组件的输出端口名取自 param_output 同级的 param_input 命名域。
            Assert.Contains(result.Wires, wire => wire.From.PortName == "Points" && wire.To.PortName == "List");
        }

        /// <summary>
        /// 嵌在组件里的源端口必须被抬到顶层对象。样本里 25 条边的来源是内嵌端口，
        /// 若不归一化，它们的端点会指向文档里找不到的 id，闭合性当场破裂。
        /// </summary>
        [Fact]
        public void SourcePortsNestedInsideComponentsAreLiftedToTheirTopLevelOwner()
        {
            WireGraphResult result = BuildFromSample();
            var topLevel = new HashSet<Guid>(result.Objects.Select(item => item.Id));

            Assert.All(result.Wires, wire => Assert.Contains(wire.From.ObjectId, topLevel));
        }

        /// <summary>
        /// 🔴 这条锁的是**刻意偏离官方 GH1 的那一处**（Boss 定案 2026-08-07）。
        ///
        /// 官方给 standalone <c>IGH_Param</c> 的 inputs 塞空数组，那些入边一条都进不了它的结果，
        /// 却又保留了同一批对象的 outputs —— 一半清空一半保留，是分支写漏的形状。
        /// 代价实测：三份真实画布上会丢 2.8% / 13.7% / 19.6% 的连线，而丢的正是
        /// Panel、Curve 容器、Graph Mapper 这类语义密度最高的节点的入边。
        /// ⛔ 别"为了对齐官方"把它删回去 —— 删了拓扑就不闭合，出度统计与连通分量分块全被带偏。
        /// </summary>
        [Fact]
        public void InboundWiresOfStandaloneParamsAreKeptEvenThoughOfficialGh1DropsThem()
        {
            WireGraphResult result = BuildFromSample();

            var standaloneParams = new HashSet<Guid>(result.Objects
                .Where(item => item.Kind == WireObjectKind.Param)
                .Select(item => item.Id));

            Assert.NotEmpty(standaloneParams);
            Assert.Contains(result.Wires, wire => standaloneParams.Contains(wire.To.ObjectId));

            // Panel 是最典型的一类：用户放它就是为了盯住某个中间值，那条入边不能丢。
            Assert.Contains(
                result.Objects.Where(item => item.Name == "Panel"),
                panel => result.Wires.Any(wire => wire.To.ObjectId == panel.Id));
        }

        [Fact]
        public void KindIsInferredFromArchiveStructureBecauseThereIsNoTypeObjectToAsk()
        {
            WireGraphResult result = BuildFromSample();
            Dictionary<string, int> byKind = result.Objects
                .GroupBy(item => item.Kind).ToDictionary(group => group.Key, group => group.Count());

            Assert.Equal(14, byKind[WireObjectKind.Slider]);
            Assert.Equal(30, byKind[WireObjectKind.Component]);
            Assert.Equal(13, byKind[WireObjectKind.Param]);
            Assert.Equal(53, byKind[WireObjectKind.Other]);
            Assert.Equal(110, byKind.Values.Sum());
        }

        /// <summary>
        /// 库归属只在非核心库的对象上出现。⛔ 为空**只表示归档没记库归属**，不表示"原生"——
        /// 部分求解器由宿主内置登记，同样不带库记录。
        /// </summary>
        [Fact]
        public void OnlyObjectsFromNonCoreLibrariesCarryALibraryId()
        {
            WireGraphResult result = BuildFromSample();

            Assert.Equal(2, result.Objects.Count(item => item.LibraryId != Guid.Empty));
        }

        [Fact]
        public void PivotIsReadFromTheAttributesChunk()
        {
            WireGraphResult result = BuildFromSample();

            // 47 个 group 的 Attributes 实测是空的，因而没有 Pivot；其余对象都有真实坐标。
            Assert.Equal(62, result.Objects.Count(item => item.X != 0f || item.Y != 0f));
        }

        /// <summary>
        /// 4.6：归档填不出的字段走 <c>UnavailableFields</c>，⛔ 不得用空串或空数组冒充"确实没有"。
        /// 两条 <c>typeName</c> 是实测后补进词汇表的——<c>param_*</c> 的 item 全集里根本没有类型名。
        /// </summary>
        [Fact]
        public void FieldsTheArchiveCannotSupplyAreDeclaredRatherThanFakedWithEmptyValues()
        {
            WireGraphResult result = BuildFromSample();

            Assert.Equal(
                new[]
                {
                    UnavailableFieldPath.WireGraphObjectCategory,
                    UnavailableFieldPath.WireGraphInputTypeName,
                    UnavailableFieldPath.WireGraphOutputTypeName,
                    UnavailableFieldPath.WireGraphObjectSubCategory,
                },
                result.UnavailableFields);

            Assert.All(result.Objects, item =>
            {
                Assert.Equal("", item.Category);
                Assert.Equal("", item.SubCategory);
                Assert.All(item.Inputs, port => Assert.Equal("", port.TypeName));
                Assert.All(item.Outputs, port => Assert.Equal("", port.TypeName));
            });
        }

    }
}
