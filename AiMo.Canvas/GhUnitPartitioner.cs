// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Common.Canvas
{
    /// <summary>
    /// 一个作者分组的事实，采集自归档或活文档。
    /// 分块算法只看这些字段，因而两条 lane 共用同一份实现，不会各写一套略有差异的规则。
    /// </summary>
    public sealed class GhGroupFact
    {
        public Guid Id { get; set; }

        public string Name { get; set; } = "";

        /// <summary>
        /// 成员的实例标识，**原样保留**——包括在文档里找不到对应对象的那些。
        /// 实测样本里就有 8 个 group 的成员全部悬空；把它们悄悄滤掉，
        /// "这个分组是空的"与"这个分组指向了一批已不存在的对象"就再也分不开了。
        /// </summary>
        public Guid[] MemberIds { get; set; } = Array.Empty<Guid>();

        /// <summary>
        /// 画布上是否可见（<c>Colour.A != 0</c>）。
        /// 全透明的分组是插件用来挂标签的载体，对人类读者不构成分组。
        /// </summary>
        public bool Visible { get; set; }
    }

    public sealed class GhUnitPartition
    {
        public GhUnit[] Units { get; set; } = Array.Empty<GhUnit>();

        public int SuppressedInvisibleGroupCount { get; set; }
    }

    /// <summary>
    /// 把画布切成组团单元。
    ///
    /// **定位是可读性分块，不是检索键**（`.gh` 的复用是整文档级的）。因此这里的已知次优
    /// 都不构成阻塞：共享输入会把两个独立任务并成一个分量、全连通的定义只产出一个单元、
    /// 未连线的控件变成孤立点。划糙了只是读起来费劲，不会导致检索失败。
    /// </summary>
    public static class GhUnitPartitioner
    {
        public static GhUnitPartition Partition(GhGroupFact[] groups, WireGraphResult graph)
        {
            if (groups == null) throw new ArgumentNullException(nameof(groups));
            if (graph == null) throw new ArgumentNullException(nameof(graph));
            if (graph.Objects == null) throw new ArgumentException("Objects must not be null.", nameof(graph));
            if (graph.Wires == null) throw new ArgumentException("Wires must not be null.", nameof(graph));

            foreach (GhGroupFact group in groups)
            {
                if (group == null) throw new ArgumentException("Group entries must not be null.", nameof(groups));
                if (group.MemberIds == null) throw new ArgumentException("A group must have a members collection.", nameof(groups));
            }

            GhGroupFact[] visible = groups.Where(group => group.Visible).ToArray();
            GhGroupFact[] outermost = SelectOutermost(visible);

            var units = new List<GhUnit>();
            var covered = new HashSet<Guid>();
            var objectIds = new HashSet<Guid>(graph.Objects.Select(item => item.Id));

            foreach (GhGroupFact group in outermost)
            {
                units.Add(BuildGroupUnit(group, graph));
                foreach (Guid member in group.MemberIds.Where(objectIds.Contains)) covered.Add(member);
            }

            units.AddRange(PartitionTheRest(graph, covered));

            units.Sort((left, right) => StringComparer.Ordinal.Compare(
                left.Origin + left.Id.ToString("D"), right.Origin + right.Id.ToString("D")));

            return new GhUnitPartition
            {
                Units = units.ToArray(),
                SuppressedInvisibleGroupCount = groups.Length - visible.Length,
            };
        }

        /// <summary>
        /// 只取最外层。判据是**被别的分组的成员列表引用**——嵌套在 GH 里就是这么表达的：
        /// 作者把子分组拖进父分组，父分组的成员列表里才会出现子分组的标识。
        ///
        /// 🔴 因此"成员集合恰好被另一个分组包含"**不算**嵌套，二者都是最外层。
        /// 那只是碰巧成员都在里面，作者并没有表达任何从属关系；
        /// 把它按嵌套处理，等于替作者做了一个他没做过的决定。
        /// 这与"重叠时二者都是最外层"是同一条规则——完全包含不过是重叠的极端情形。
        ///
        /// ⚠ 引用关系只在**可见**分组之间看。先抑制再判最外层：
        /// 否则一个不可见的标签分组会把它引用的可见分组挤成"非最外层"，
        /// 而那个标签分组自己又不产出单元，被引用者就此凭空消失。
        /// </summary>
        static GhGroupFact[] SelectOutermost(GhGroupFact[] visible)
        {
            var referenced = new HashSet<Guid>(visible.SelectMany(group => group.MemberIds));
            GhGroupFact[] outermost = visible.Where(group => !referenced.Contains(group.Id)).ToArray();

            // 引用成环时（A 的成员含 B、B 的成员含 A）每个分组都"被引用"，按上面的规则会一个都不剩——
            // 作者的分组就此整批消失，成员掉进自动分块。对象本身不会丢，但作者亲手圈出来的边界丢了，
            // 而那是这份清单里最可信的一类信息。环是病态输入（GH 的界面一般造不出来），
            // 但归档是可以手工拼的，所以这里退一步：**一个都选不出来时，可见分组全部当最外层**。
            // ⚠ 局部成环（环外还有别的分组）仍会让环内那几个降级——那种情形留给它降级，
            //    因为强行保留会与"被引用即非最外层"直接冲突。
            return outermost.Length == 0 ? visible : outermost;
        }

        static GhUnit BuildGroupUnit(GhGroupFact group, WireGraphResult graph)
        {
            var members = new HashSet<Guid>(group.MemberIds);

            return new GhUnit
            {
                Id = group.Id,
                Name = group.Name,
                Origin = GhUnitOrigin.AuthorGroup,
                MemberIds = Ordered(group.MemberIds),
                LibraryIds = LibrariesOf(graph, members),
                EntryCandidates = EntryPointsOf(graph, members),
                ExitCandidates = ExitPointsOf(graph, members),
            };
        }

        /// <summary>
        /// 没被任何可见分组盖住的对象，按**弱连通分量**分。
        ///
        /// 边只在这批对象**之间**算：跨越分组边界的边，另一端已经属于某个作者分组的单元，
        /// 把它算进来会让分量顺着那条边把整张图吞掉。
        ///
        /// 孤立对象（无边）全部并成**一个** <see cref="GhUnitOrigin.Ungrouped"/> 单元。
        /// 一个未连线的滑杆自成一个"组团"是纯噪声，而真实画布里这种对象成片存在。
        /// </summary>
        static IEnumerable<GhUnit> PartitionTheRest(WireGraphResult graph, HashSet<Guid> covered)
        {
            Guid[] rest = graph.Objects
                .Select(item => item.Id)
                .Where(id => !covered.Contains(id))
                .ToArray();
            if (rest.Length == 0) yield break;

            var remaining = new HashSet<Guid>(rest);
            Dictionary<Guid, List<Guid>> adjacency = BuildAdjacency(graph, remaining);

            var seen = new HashSet<Guid>();
            var loose = new List<Guid>();

            foreach (Guid start in rest.OrderBy(id => id.ToString("D"), StringComparer.Ordinal))
            {
                if (!seen.Add(start)) continue;

                Guid[] component = Reach(start, adjacency, seen);
                if (component.Length == 1 && !adjacency.ContainsKey(start))
                {
                    loose.Add(start);
                    continue;
                }

                var members = new HashSet<Guid>(component);
                yield return new GhUnit
                {
                    // ⚠ 分量没有天然标识,只能借用成员里排序最小的那个。
                    // 它**不稳定**——增删对象会换掉这个 id。可接受的前提是单元不是检索键。
                    Id = component[0],
                    Origin = GhUnitOrigin.ConnectedComponent,
                    MemberIds = component,
                    LibraryIds = LibrariesOf(graph, members),
                    EntryCandidates = EntryPointsOf(graph, members),
                    ExitCandidates = ExitPointsOf(graph, members),
                };
            }

            if (loose.Count == 0) yield break;

            var looseMembers = new HashSet<Guid>(loose);
            yield return new GhUnit
            {
                Id = loose.OrderBy(id => id.ToString("D"), StringComparer.Ordinal).First(),
                Origin = GhUnitOrigin.Ungrouped,
                MemberIds = Ordered(loose.ToArray()),
                LibraryIds = LibrariesOf(graph, looseMembers),
            };
        }

        static Dictionary<Guid, List<Guid>> BuildAdjacency(WireGraphResult graph, HashSet<Guid> scope)
        {
            var adjacency = new Dictionary<Guid, List<Guid>>();

            foreach (Wire wire in graph.Wires)
            {
                Guid from = wire.From.ObjectId;
                Guid to = wire.To.ObjectId;
                if (from == to || !scope.Contains(from) || !scope.Contains(to)) continue;

                Link(adjacency, from, to);
                Link(adjacency, to, from);
            }

            return adjacency;
        }

        static void Link(Dictionary<Guid, List<Guid>> adjacency, Guid from, Guid to)
        {
            if (!adjacency.TryGetValue(from, out List<Guid>? neighbours))
            {
                adjacency[from] = neighbours = new List<Guid>();
            }

            neighbours.Add(to);
        }

        static Guid[] Reach(Guid start, Dictionary<Guid, List<Guid>> adjacency, HashSet<Guid> seen)
        {
            var component = new List<Guid> { start };
            var pending = new Stack<Guid>();
            pending.Push(start);

            while (pending.Count > 0)
            {
                Guid current = pending.Pop();
                if (!adjacency.TryGetValue(current, out List<Guid>? neighbours)) continue;

                foreach (Guid neighbour in neighbours)
                {
                    if (!seen.Add(neighbour)) continue;

                    component.Add(neighbour);
                    pending.Push(neighbour);
                }
            }

            return Ordered(component.ToArray());
        }

        // ------------------------------------------------------------ 单元事实

        /// <summary>
        /// 该块从哪里接数据：块内、且没有任何**块内**入边的对象。
        /// ⚠ 与文档级的入口候选不同——那条看的是全局入度，这条看的是**相对于块边界**，
        /// 因为组团级要回答的是"照着这块写代码时，输入从哪来"。
        /// </summary>
        static Guid[] EntryPointsOf(WireGraphResult graph, HashSet<Guid> members)
        {
            var fed = new HashSet<Guid>(graph.Wires
                .Where(wire => members.Contains(wire.To.ObjectId) && members.Contains(wire.From.ObjectId))
                .Select(wire => wire.To.ObjectId));

            return Ordered(members.Where(id => !fed.Contains(id)).ToArray());
        }

        static Guid[] ExitPointsOf(WireGraphResult graph, HashSet<Guid> members)
        {
            var drained = new HashSet<Guid>(graph.Wires
                .Where(wire => members.Contains(wire.From.ObjectId) && members.Contains(wire.To.ObjectId))
                .Select(wire => wire.From.ObjectId));

            return Ordered(members.Where(id => !drained.Contains(id)).ToArray());
        }

        static Guid[] LibrariesOf(WireGraphResult graph, HashSet<Guid> members)
        {
            return Ordered(graph.Objects
                .Where(item => members.Contains(item.Id) && item.LibraryId != Guid.Empty)
                .Select(item => item.LibraryId)
                .Distinct()
                .ToArray());
        }

        static Guid[] Ordered(Guid[] ids)
            => ids.OrderBy(id => id.ToString("D"), StringComparer.Ordinal).ToArray();
    }
}
