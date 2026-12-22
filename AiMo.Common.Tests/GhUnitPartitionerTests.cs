// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using AiMo.Common.Canvas;
using CsCheck;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 组团分块（tasks 8.10–8.12、8.19、8.24）。
    ///
    /// 分块是**可读性分块，不是检索键**。已知的次优（共享输入把两个任务并成一块、
    /// 全连通定义只出一个单元）都不构成阻塞；这里守住的是那些会**丢信息**的失误。
    /// </summary>
    public class GhUnitPartitionerTests
    {
        const int Iterations = 300;

        // ---------------------------------------------------------- 最外层

        /// <summary>
        /// 嵌套在 GH 里的表达方式是**父分组的成员列表里含子分组的标识**。
        /// 被引用的那个不是最外层，它的成员照旧留在自己的 `MemberIds` 里（父单元不吞并它们）。
        /// </summary>
        [Fact]
        public void AGroupReferencedByAnotherGroupIsNotOutermost()
        {
            Guid parent = Id(1);
            Guid child = Id(2);
            var graph = GraphOf(Id(10), Id(11));

            GhUnitPartition partition = GhUnitPartitioner.Partition(
                new[]
                {
                    Group(parent, "parent", child, Id(10)),
                    Group(child, "child", Id(11)),
                },
                graph);

            GhUnit unit = Assert.Single(partition.Units.Where(item => item.Origin == GhUnitOrigin.AuthorGroup));
            Assert.Equal(parent, unit.Id);
        }

        /// <summary>
        /// 🔴 **成员集合恰好被另一个分组包含，不算嵌套。** 二者都是最外层。
        ///
        /// 那只是碰巧成员都在里面——作者没有把子分组拖进父分组，成员列表里就不会出现它的标识，
        /// 也就没有表达任何从属关系。按嵌套处理等于替作者做了一个他没做过的决定。
        /// 这与"重叠时二者都是最外层"是同一条规则：完全包含不过是重叠的极端情形。
        /// v2 样本上确有这么一对（{4 成员} ⊆ {8 成员} 却未被引用）。
        /// </summary>
        [Fact]
        public void AGroupWhoseMembersHappenToBeASubsetIsStillOutermost()
        {
            var graph = GraphOf(Id(10), Id(11), Id(12));

            GhUnitPartition partition = GhUnitPartitioner.Partition(
                new[]
                {
                    Group(Id(1), "wide", Id(10), Id(11), Id(12)),
                    Group(Id(2), "narrow", Id(10), Id(11)),
                },
                graph);

            Assert.Equal(2, partition.Units.Count(unit => unit.Origin == GhUnitOrigin.AuthorGroup));
        }

        /// <summary>重叠时共享对象**同时进两个单元**——唯一归属的约束不存在。</summary>
        [Fact]
        public void OverlappingGroupsBothSurviveAndShareTheirCommonMembers()
        {
            var graph = GraphOf(Id(10), Id(11), Id(12));

            GhUnitPartition partition = GhUnitPartitioner.Partition(
                new[]
                {
                    Group(Id(1), "left", Id(10), Id(11)),
                    Group(Id(2), "right", Id(11), Id(12)),
                },
                graph);

            GhUnit[] authored = partition.Units.Where(unit => unit.Origin == GhUnitOrigin.AuthorGroup).ToArray();
            Assert.Equal(2, authored.Length);
            Assert.Equal(2, authored.Count(unit => unit.MemberIds.Contains(Id(11))));
        }

        /// <summary>
        /// ⚠ **先抑制不可见分组，再判最外层。** 顺序反过来的话，一个不可见的标签分组会把它引用的
        /// 可见分组挤成"非最外层"，而标签分组自己又不产出单元——被引用的那个就此凭空消失。
        /// </summary>
        [Fact]
        public void AnInvisibleGroupCannotDemoteTheVisibleGroupItReferences()
        {
            var graph = GraphOf(Id(10));

            GhUnitPartition partition = GhUnitPartitioner.Partition(
                new[]
                {
                    Invisible(Id(1), "label", Id(2)),
                    Group(Id(2), "real", Id(10)),
                },
                graph);

            GhUnit unit = Assert.Single(partition.Units.Where(item => item.Origin == GhUnitOrigin.AuthorGroup));
            Assert.Equal(Id(2), unit.Id);
            Assert.Equal(1, partition.SuppressedInvisibleGroupCount);
        }

        /// <summary>
        /// 8.24：不可见（<c>Colour.A == 0</c>）的分组不产出单元，但**被抑制的条数必须报出来**。
        /// ⛔ 判据不能换成"单成员就丢"——用户手画的单电池分组是可见的，那样会被误删。
        /// </summary>
        [Fact]
        public void AVisibleSingleMemberGroupSurvivesWhileAnInvisibleOneIsSuppressed()
        {
            var graph = GraphOf(Id(10), Id(11));

            GhUnitPartition partition = GhUnitPartitioner.Partition(
                new[]
                {
                    Group(Id(1), "hand drawn", Id(10)),
                    Invisible(Id(2), "plugin label", Id(11)),
                },
                graph);

            GhUnit unit = Assert.Single(partition.Units.Where(item => item.Origin == GhUnitOrigin.AuthorGroup));
            Assert.Equal(Id(1), unit.Id);
            Assert.Equal(1, partition.SuppressedInvisibleGroupCount);
        }

        /// <summary>
        /// 引用成环时（A 的成员含 B、B 的成员含 A），"被引用即非最外层"会把两个都判掉，
        /// 于是作者的分组**整批消失**，成员掉进自动分块。对象本身不丢（P8′ 仍成立），
        /// 但作者亲手圈的边界是这份清单里最可信的一类信息，不该因为一个病态输入就整批放弃。
        ///
        /// 环在 GH 界面上一般造不出来，可归档是能手工拼的。兜底：一个都选不出来时，可见分组全部当最外层。
        /// </summary>
        [Fact]
        public void GroupsThatReferenceEachOtherAreAllKeptRatherThanAllDropped()
        {
            var graph = GraphOf(Id(10), Id(11));

            GhUnitPartition partition = GhUnitPartitioner.Partition(
                new[]
                {
                    Group(Id(1), "a", Id(2), Id(10)),
                    Group(Id(2), "b", Id(1), Id(11)),
                },
                graph);

            Assert.Equal(2, partition.Units.Count(unit => unit.Origin == GhUnitOrigin.AuthorGroup));
        }

        /// <summary>成员在文档里找不到时，标识仍要留在单元里——"空分组"与"指向已删对象的分组"不是一回事。</summary>
        [Fact]
        public void MembersThatResolveToNothingAreStillListed()
        {
            Guid ghost = Id(99);
            var graph = GraphOf(Id(10));

            GhUnitPartition partition = GhUnitPartitioner.Partition(
                new[] { Group(Id(1), "haunted", Id(10), ghost) }, graph);

            GhUnit unit = Assert.Single(partition.Units.Where(item => item.Origin == GhUnitOrigin.AuthorGroup));
            Assert.Contains(ghost, unit.MemberIds);
        }

        // ---------------------------------------------------------- 剩余对象

        /// <summary>没被分组盖住的对象按弱连通分量分，来源标为 <c>ConnectedComponent</c>。</summary>
        [Fact]
        public void UncoveredObjectsFallIntoWeaklyConnectedComponents()
        {
            WireGraphResult graph = GraphOf(Id(10), Id(11), Id(12), Id(13));
            graph.Wires = new[] { Wire(Id(10), Id(11)), Wire(Id(12), Id(13)) };

            GhUnitPartition partition = GhUnitPartitioner.Partition(Array.Empty<GhGroupFact>(), graph);

            GhUnit[] components = partition.Units
                .Where(unit => unit.Origin == GhUnitOrigin.ConnectedComponent).ToArray();
            Assert.Equal(2, components.Length);
            Assert.All(components, unit => Assert.Equal(2, unit.MemberIds.Length));
        }

        /// <summary>
        /// 边只在**未覆盖的对象之间**算。跨越分组边界的边，另一端已经属于某个作者分组的单元；
        /// 把它算进来，分量会顺着那条边把整张图吞掉。
        /// </summary>
        [Fact]
        public void ComponentsDoNotLeakThroughWiresThatCrossAGroupBoundary()
        {
            WireGraphResult graph = GraphOf(Id(10), Id(11), Id(12));
            graph.Wires = new[] { Wire(Id(10), Id(11)), Wire(Id(11), Id(12)) };

            GhUnitPartition partition = GhUnitPartitioner.Partition(
                new[] { Group(Id(1), "grouped", Id(11)) }, graph);

            // 10 与 12 都只经由已分组的 11 相连，因而各自成为孤立对象而非一个分量。
            Assert.Empty(partition.Units.Where(unit => unit.Origin == GhUnitOrigin.ConnectedComponent));
            GhUnit loose = Assert.Single(partition.Units.Where(unit => unit.Origin == GhUnitOrigin.Ungrouped));
            Assert.Equal(new[] { Id(10), Id(12) }, loose.MemberIds);
        }

        /// <summary>孤立对象合并成**一个**单元。真实画布里未连线的控件成片存在，一个一个单元纯属噪声。</summary>
        [Fact]
        public void LooseObjectsCollapseIntoASingleUngroupedUnit()
        {
            WireGraphResult graph = GraphOf(Id(10), Id(11), Id(12));

            GhUnitPartition partition = GhUnitPartitioner.Partition(Array.Empty<GhGroupFact>(), graph);

            GhUnit loose = Assert.Single(partition.Units);
            Assert.Equal(GhUnitOrigin.Ungrouped, loose.Origin);
            Assert.Equal(3, loose.MemberIds.Length);
        }

        // ---------------------------------------------------------- 单元事实

        /// <summary>
        /// 组团级的入口/出口是**相对于块边界**的，与文档级那条看全局入度的不同：
        /// 它要回答的是"照着这块写代码时，输入从哪来"。
        /// </summary>
        [Fact]
        public void UnitInterfaceIsRelativeToTheUnitBoundaryNotTheWholeDocument()
        {
            WireGraphResult graph = GraphOf(Id(10), Id(11), Id(12));
            graph.Wires = new[] { Wire(Id(10), Id(11)), Wire(Id(11), Id(12)) };

            GhUnitPartition partition = GhUnitPartitioner.Partition(
                new[] { Group(Id(1), "middle", Id(11), Id(12)) }, graph);

            GhUnit unit = Assert.Single(partition.Units.Where(item => item.Origin == GhUnitOrigin.AuthorGroup));

            // 11 在块内没有入边（喂它的 10 在块外），因而是这一块的输入口。
            Assert.Equal(new[] { Id(11) }, unit.EntryCandidates);
            Assert.Equal(new[] { Id(12) }, unit.ExitCandidates);
        }

        [Fact]
        public void UnitsCarryTheLibrariesTheirMembersComeFrom()
        {
            Guid library = Id(200);
            WireGraphResult graph = GraphOf(Id(10), Id(11));
            graph.Objects.First(item => item.Id == Id(10)).LibraryId = library;

            GhUnitPartition partition = GhUnitPartitioner.Partition(
                new[] { Group(Id(1), "uses a plugin", Id(10), Id(11)) }, graph);

            GhUnit unit = Assert.Single(partition.Units.Where(item => item.Origin == GhUnitOrigin.AuthorGroup));
            Assert.Equal(new[] { library }, unit.LibraryIds);
        }

        // ---------------------------------------------------------- P8′

        /// <summary>
        /// **P8′ 对象不丢失**：每个对象要么落在某个单元里，要么落在未分组单元里，
        /// 且**允许同时出现在多个单元里**（重叠分组就会这样）。
        ///
        /// 生成器刻意每轮都造出重叠分组与游离对象——这条属性的价值全在这两种情形上，
        /// 靠随机撞出来不可靠。
        /// </summary>
        [Fact]
        public void P8_NoObjectDisappearsEvenWithOverlappingGroupsAndLooseObjects()
        {
            PartitionCases.Sample(
                partitioned =>
                {
                    var placed = new HashSet<Guid>(partitioned.Partition.Units.SelectMany(unit => unit.MemberIds));

                    Assert.All(partitioned.Graph.Objects, item => Assert.Contains(item.Id, placed));
                },
                iter: Iterations);
        }

        /// <summary>
        /// P8′ 的另一半：**允许**同一个对象出现在多个单元里，而且在有重叠分组时它**必须**出现。
        /// 只断言"没有对象消失"是不够的——一个把重叠压平成唯一归属的实现同样不丢对象，照样全绿。
        /// </summary>
        [Fact]
        public void P8_OverlappingMembershipSurvivesRatherThanBeingCollapsed()
        {
            PartitionCases.Sample(
                partitioned => Assert.NotEmpty(MultiplyOwned(partitioned.Partition.Units)),
                iter: Iterations);
        }

        /// <summary>
        /// P8′ 的证伪半边：真的走一遍**压平成唯一归属**的实现（每个对象只留在遇到的第一个单元里），
        /// 断言重叠就此消失——上面那条正向断言因而确实有鉴别力。
        ///
        /// ⛔ 这里必须真的压平。先前这条只断言"生成器造出了共享成员"，
        /// 那是同义反复：它恒真，产品代码怎么写都绿。
        /// </summary>
        [Fact]
        public void P8_Mutant_FlatteningIntoSoleOwnershipDestroysTheOverlap()
        {
            PartitionCases.Sample(
                partitioned =>
                {
                    GhUnit[] flattened = MutantFlattenToSoleOwnership(partitioned.Partition.Units);

                    Assert.Empty(MultiplyOwned(flattened));

                    // 压平不丢对象——正因如此，"没有对象消失"那条断言拦不住它。
                    Assert.Equal(
                        partitioned.Partition.Units.SelectMany(unit => unit.MemberIds).Distinct().OrderBy(id => id),
                        flattened.SelectMany(unit => unit.MemberIds).Distinct().OrderBy(id => id));
                },
                iter: Iterations);
        }

        static Guid[] MultiplyOwned(GhUnit[] units)
        {
            return units
                .SelectMany(unit => unit.MemberIds.Distinct())
                .GroupBy(id => id)
                .Where(group => group.Count() > 1)
                .Select(group => group.Key)
                .ToArray();
        }

        /// <summary>⛔ 突变体，只许存在于本文件：把每个对象钉死在它遇到的第一个单元上。</summary>
        static GhUnit[] MutantFlattenToSoleOwnership(GhUnit[] units)
        {
            var claimed = new HashSet<Guid>();

            return units.Select(unit => new GhUnit
            {
                Id = unit.Id,
                Name = unit.Name,
                Origin = unit.Origin,
                MemberIds = unit.MemberIds.Where(member => claimed.Add(member)).ToArray(),
                LibraryIds = unit.LibraryIds,
                EntryCandidates = unit.EntryCandidates,
                ExitCandidates = unit.ExitCandidates,
            }).ToArray();
        }

        // ---------------------------------------------------------- 生成器

        sealed class PartitionedCase
        {
            public WireGraphResult Graph { get; set; } = new WireGraphResult();

            public GhUnitPartition Partition { get; set; } = new GhUnitPartition();
        }

        /// <summary>每轮都含：一对真重叠的可见分组、若干不可见标签分组、若干游离对象。</summary>
        static Gen<PartitionedCase> PartitionCases =>
            from objectCount in Gen.Int[4, 12]
            from overlapAt in Gen.Int[0, 2]
            from labelCount in Gen.Int[0, 4]
            from edges in Gen.Select(Gen.Int[0, 11], Gen.Int[0, 11]).Array[0, 10]
            select BuildCase(objectCount, overlapAt, labelCount, edges);

        static PartitionedCase BuildCase(
            int objectCount, int overlapAt, int labelCount, (int From, int To)[] edges)
        {
            WireGraphResult graph = GraphOf(Enumerable.Range(10, objectCount).Select(Id).ToArray());
            graph.Wires = edges
                .Select(edge => Wire(Id(10 + edge.From % objectCount), Id(10 + edge.To % objectCount)))
                .ToArray();

            // 两个分组共享 objectCount 上的一个成员，且互不包含 —— 真重叠。
            int shared = 10 + overlapAt % Math.Max(1, objectCount - 2);
            var groups = new List<GhGroupFact>
            {
                Group(Id(1), "left", Id(shared), Id(shared + 1)),
                Group(Id(2), "right", Id(shared), Id(shared + 2)),
            };
            groups.AddRange(Enumerable.Range(0, labelCount)
                .Select(index => Invisible(Id(50 + index), "label", Id(10 + index % objectCount))));

            return new PartitionedCase
            {
                Graph = graph,
                Partition = GhUnitPartitioner.Partition(groups.ToArray(), graph),
            };
        }

        // ---------------------------------------------------------- 辅助

        static GhGroupFact Group(Guid id, string name, params Guid[] members)
            => new GhGroupFact { Id = id, Name = name, MemberIds = members, Visible = true };

        static GhGroupFact Invisible(Guid id, string name, params Guid[] members)
            => new GhGroupFact { Id = id, Name = name, MemberIds = members, Visible = false };

        static WireGraphResult GraphOf(params Guid[] ids)
            => new WireGraphResult { Objects = ids.Select(id => new WireObject { Id = id }).ToArray() };

        static Wire Wire(Guid from, Guid to)
            => new Wire
            {
                From = new Endpoint { ObjectId = from, PortName = "Out" },
                To = new Endpoint { ObjectId = to, PortName = "In" },
            };

        static Guid Id(int index) => new Guid($"{index:D8}-0000-0000-0000-000000000000");
    }
}
