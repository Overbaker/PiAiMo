// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using AiMo.Common.Canvas;
using AiMo.Common.Transport;
using CsCheck;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 块 B′ 的三条属性（tasks 3.1–3.3）。
    ///
    /// 每条不变量都配一个**故意写错的参照实现**（下称突变体），并断言突变体在同一份随机输入上
    /// 违反同一条不变量。没有这一半，绿灯只能说明"断言没被触发"，不能说明产品代码真做对了那件事——
    /// tasks 里每条属性都写了 FALSIFICATION，而"改产品代码看它变红"在测试运行时做不到，
    /// 突变对照是把那句承诺变成可执行断言的方式。
    ///
    /// ⛔ 突变体必须真的走一遍构建逻辑。把期望集合直接复制两份再断言"它不满足恰好一次"是同义反复，
    /// 那种断言恒真、鉴别力为零，产品代码怎么写它都绿。
    /// ⛔ 突变体只许存在于本文件，是判据的一部分，不是备用实现，不得被任何生产路径引用。
    ///
    /// 每条属性的证伪力已用真实突变检验过一次（临时改坏产品代码再改回）：
    /// 去掉 <see cref="WireBuilder"/> 的去重 → P1 三条变红；
    /// 把 <see cref="EndpointNormalizer"/> 改成直接取端口 id → P2 变红；
    /// 去掉 <see cref="WireGraphOrdering"/> 的排序 → P1 两条与 P3 变红。
    /// </summary>
    public class CanvasWireGraphPropertyTests
    {
        /// <summary>
        /// ⛔ 不要在这里钉死种子。真正的代价不是"样本被冻住"——CsCheck 只用显式种子生成**第一个**样本，
        /// 其余仍走 PCG，钉死它并不会消灭跨运行的输入多样性。代价是它会**盖掉 <c>CsCheck_Seed</c> 环境变量**：
        /// 失败后想拿报告里那个种子重放，还得先回来改代码。仓内其余二十余处 <c>Sample</c> 调用同样不带种子。
        /// </summary>
        const int Iterations = 300;

        /// <summary>
        /// 端口名刻意覆盖空串、仅大小写之差、纯数字与非 ASCII。
        /// 空串压的是"空端口名不被当成缺失"；"A"/"a" 压的是序数比较——若哪天有人把 Ordinal 换成
        /// 忽略大小写或当前区域性的比较，只有这类标签能把它抓出来。
        /// </summary>
        static readonly Gen<string> PortLabels =
            Gen.OneOfConst("", "A", "a", "B", "10", "2", "端口", "ä", "😀");

        // ---------------------------------------------------------------- P1

        /// <summary>
        /// P1 不变量：连线数组内不存在两条 (From, To) 相等的记录，且每条真实连接都有对应记录。
        /// 期望集由输入**独立推导**（LINQ 展开去重），与被测实现的 HashSet + List 是两套算法，因而是合法 oracle。
        /// </summary>
        [Fact]
        public void P1_EachConnectionIsEmittedExactlyOnce()
        {
            WiringGen.Sample(
                wiring =>
                {
                    WireKey[] emitted = WireBuilder.Build(wiring).Select(ToKey).ToArray();

                    Assert.Equal(emitted.Length, emitted.Distinct().Count());
                    Assert.Equal(ExpectedConnections(wiring), emitted);
                },
                iter: Iterations);
        }

        /// <summary>空画布是合法输入。它从随机生成器里被排除，改在这里钉死，免得白耗采样预算。</summary>
        [Fact]
        public void P1_AnEmptyCanvasEmitsNoWires()
        {
            Assert.Empty(WireBuilder.Build(Array.Empty<InputPortSources>()));
        }

        /// <summary>P1 的"打乱遍历顺序"一半：输入端口的排列不得改变产出。</summary>
        [Fact]
        public void P1_ShufflingInputPortsDoesNotChangeOutput()
        {
            ShuffledWiringGen.Sample(
                pair => Assert.Equal(
                    WireBuilder.Build(pair.Original).Select(ToKey),
                    WireBuilder.Build(pair.Shuffled).Select(ToKey)),
                iter: Iterations);
        }

        /// <summary>
        /// P1 突变体之一：照原样走一遍发射，只把去重那一步拿掉。
        /// 同一来源在同一输入端口上出现两次时，它把同一条线发射两遍。
        /// </summary>
        [Fact]
        public void P1_Mutant_BuilderWithoutDedup_EmitsDuplicateRecords()
        {
            DuplicateSourceWiringGen.Sample(
                wiring =>
                {
                    WireKey[] mutant = MutantBuildWithoutDedup(wiring);

                    Assert.NotEqual(mutant.Length, mutant.Distinct().Count());
                    Assert.NotEqual(WireBuilder.Build(wiring).Select(ToKey), Canonical(mutant));
                },
                iter: Iterations);
        }

        /// <summary>
        /// P1 突变体之二：同时从来源侧与去向侧发射——正是官方压缩机制刻意避免的那件事。
        ///
        /// 生成器给的是严格低索引→高索引的无环图，理由是**双向发射在对称图上根本测不出来**：
        /// 若 A→B 与 B→A 同时存在，反向记录与已有的正向记录逐字段重合，突变体的产出与正确产出一模一样。
        /// 排除反向边之后正反两个集合不相交，记录数必然翻倍。
        /// </summary>
        [Fact]
        public void P1_Mutant_BothDirections_AddsOneReverseRecordPerConnection()
        {
            AcyclicWiringGen.Sample(
                wiring =>
                {
                    Wire[] emitted = WireBuilder.Build(wiring);
                    WireKey[] mutant = MutantBuildBothDirections(wiring);

                    // 长度翻倍之后再比"两个序列不等"是长度断言的推论，没有独立鉴别力。
                    // 有独立价值的是这条：多出来的确实是**额外**记录，正向记录一条没少。
                    Assert.Equal(emitted.Length * 2, mutant.Length);
                    Assert.All(emitted, wire => Assert.Contains(ToKey(wire), mutant));
                },
                iter: Iterations);
        }

        /// <summary>
        /// P1 的 FALSIFICATION 还有一句是"必须编译不过"。编译期约束在运行时的兑现方式是断言 API 形状：
        /// 构建器只接受输入端口及其来源，形状里根本没有接收者集合可填，
        /// 于是"同时喂 Sources 与 Recipients"在调用方那侧无从表达。
        ///
        /// 这里钉死公开属性的**全集**而不是只拦名字里带 Recipient 的成员——后者拦不住
        /// Targets / Destinations / Sinks 这类同义命名，形状守卫就成了纸糊的。
        /// </summary>
        [Fact]
        public void P1_BuilderInputShapeExposesNothingBesidesInputPortAndSources()
        {
            MethodInfo build = Assert.Single(
                typeof(WireBuilder).GetMethods(BindingFlags.Public | BindingFlags.Static).Where(m => m.Name == "Build"));
            Assert.Equal(typeof(InputPortSources[]), Assert.Single(build.GetParameters()).ParameterType);

            Assert.Equal(
                new[] { nameof(InputPortSources.InputPort), nameof(InputPortSources.Sources) },
                typeof(InputPortSources).GetProperties(BindingFlags.Public | BindingFlags.Instance)
                    .Select(property => property.Name)
                    .OrderBy(name => name, StringComparer.Ordinal));
        }

        /// <summary>
        /// 去重必须是**跨输入端口项**的。随机生成器总把同一目标端口合并成一项，于是同一条连线
        /// 不可能横跨两项——把产品的去重集合从方法级挪进内层循环，那批随机属性照样全绿。
        /// 这条专门堵那个洞：两项声明同一个输入端口，只有方法级去重能把它收敛回一条。
        /// </summary>
        [Fact]
        public void P1_DeduplicationSpansSeparateInputPortEntries()
        {
            Guid from = new Guid("0000000a-0000-0000-0000-000000000000");
            Guid to = new Guid("0000000b-0000-0000-0000-000000000000");

            InputPortSources Entry() => new InputPortSources
            {
                InputPort = new Endpoint { ObjectId = to, PortName = "In" },
                Sources = new[] { new Endpoint { ObjectId = from, PortName = "Out" } },
            };

            Assert.Single(WireBuilder.Build(new[] { Entry(), Entry() }));
        }

        // ---------------------------------------------------------------- P2

        /// <summary>
        /// P2 不变量：每个端点的对象标识都能在对象数组里找到。
        /// 图里刻意含"源端口嵌在组件内"的边，归一化必须把它抬到顶层组件。
        /// </summary>
        [Fact]
        public void P2_EveryEndpointResolvesToATopLevelObject()
        {
            NestedGraphGen.Sample(
                graph =>
                {
                    WireGraphResult result = BuildNested(graph, EndpointNormalizer.Normalize);
                    var topLevel = new HashSet<Guid>(result.Objects.Select(o => o.Id));

                    Assert.All(result.Wires, wire =>
                    {
                        Assert.Contains(wire.From.ObjectId, topLevel);
                        Assert.Contains(wire.To.ObjectId, topLevel);
                    });
                },
                iter: Iterations);
        }

        /// <summary>
        /// P2 突变体：整张图改用"端点直接取端口自身标识"的归一化，不问顶层归属。
        /// 生成器保证至少一条边源自嵌套端口，且嵌套端口 id 落在与顶层对象不相交的取值域，
        /// 闭合性因而必然破裂——不是碰运气破裂。
        /// </summary>
        [Fact]
        public void P2_Mutant_EndpointKeepsPortIdentity_BreaksClosure()
        {
            NestedGraphGen.Sample(
                graph =>
                {
                    WireGraphResult result = BuildNested(graph, MutantNormalizeToPortItself);
                    var topLevel = new HashSet<Guid>(result.Objects.Select(o => o.Id));

                    Assert.Contains(result.Wires, wire => !topLevel.Contains(wire.From.ObjectId));
                },
                iter: Iterations);
        }

        /// <summary>自指归属不得被当成"找不到外层"而失败，端点回落为端口自身标识。</summary>
        [Fact]
        public void P2_SelfOwnershipFallsBackToThePortItself()
        {
            Gen.Select(Gen.Guid, PortLabels).Sample(
                pair =>
                {
                    Assert.Equal(pair.Item1, EndpointNormalizer.Normalize(pair.Item1, pair.Item2, pair.Item1).ObjectId);
                    Assert.Equal(pair.Item1, EndpointNormalizer.Normalize(pair.Item1, pair.Item2, null).ObjectId);
                },
                iter: Iterations);
        }

        // ---------------------------------------------------------------- P3

        /// <summary>
        /// P3 不变量：两种遍历顺序经规范排序后逐字段相同。
        /// 指纹走 <see cref="ControlJson"/>，因而递归覆盖 WireObject / PortInfo / Endpoint 的全部公开字段——
        /// 手写指纹只比对 id 与端口名，日后新增的字段会悄悄漏出比对范围。
        /// </summary>
        [Fact]
        public void P3_CanonicalOrderingErasesTraversalOrder()
        {
            ShuffledResultGen.Sample(
                pair =>
                {
                    WireGraphOrdering.Apply(pair.Original);
                    WireGraphOrdering.Apply(pair.Shuffled);

                    Assert.Equal(ControlJson.Serialize(pair.Original), ControlJson.Serialize(pair.Shuffled));
                },
                iter: Iterations);
        }

        /// <summary>
        /// P3 突变体：跳过规范排序。生成器保证两个排列确实不同，产出因而必然分叉——
        /// 这正是"去掉规范排序 → 变红"的可执行形式。
        /// </summary>
        [Fact]
        public void P3_Mutant_WithoutCanonicalOrdering_TraversalOrdersDiverge()
        {
            ShuffledResultGen.Sample(
                pair => Assert.NotEqual(ControlJson.Serialize(pair.Original), ControlJson.Serialize(pair.Shuffled)),
                iter: Iterations);
        }

        // ---------------------------------------------------------- 生成器

        /// <summary>
        /// 至少一条边。空画布另有一条钉死的边界用例——把它混进随机预算里只会让 P1 的两条正向断言
        /// 时不时退化成"空集等于空集"，白耗一次采样。
        /// </summary>
        static Gen<InputPortSources[]> WiringGen =>
            from objectCount in Gen.Int[2, 6]
            from edges in EdgeGen.Array[1, 14]
            select GroupIntoInputPorts(objectCount, edges);

        /// <summary>保证至少一条来源在同一输入端口上重复出现，用来压住去重路径。</summary>
        static Gen<InputPortSources[]> DuplicateSourceWiringGen =>
            from objectCount in Gen.Int[2, 6]
            from edges in EdgeGen.Array[1, 10]
            select GroupIntoInputPorts(objectCount, edges.Concat(new[] { edges[0] }).ToArray());

        /// <summary>
        /// 严格低索引→高索引：既排除自环，也保证反向边不存在。
        /// 另锚一条 0→1 的边——随机边可能被自环过滤到一条不剩，而空图上"多产出反向记录"无从谈起。
        /// </summary>
        static Gen<InputPortSources[]> AcyclicWiringGen =>
            from objectCount in Gen.Int[2, 6]
            from edges in EdgeGen.Array[1, 10]
            from anchorFrom in PortLabels
            from anchorTo in PortLabels
            select GroupIntoInputPorts(
                objectCount,
                new[] { new Edge(0, 1, anchorFrom, anchorTo) }
                    .Concat(edges.Select(e => Ascending(e, objectCount)).Where(e => e.From != e.To))
                    .ToArray());

        static Gen<Edge> EdgeGen =>
            from fromIndex in Gen.Int[0, 5]
            from toIndex in Gen.Int[0, 5]
            from fromPort in PortLabels
            from toPort in PortLabels
            select new Edge(fromIndex, toIndex, fromPort, toPort);

        /// <summary>
        /// 锚两条指向**不同**输入端口的边，保证至少有两个端口可以换位；再经 <see cref="EnsureDifferent"/>
        /// 保证排列确实发生。少了这两道，只有一个输入端口的图会让"打乱顺序不改变产出"退化成自等断言。
        /// </summary>
        static Gen<(InputPortSources[] Original, InputPortSources[] Shuffled)> ShuffledWiringGen =>
            from objectCount in Gen.Int[3, 6]
            from edges in EdgeGen.Array[0, 12]
            from swaps in Gen.Int[0, 31].Array[1, 12]
            let wiring = GroupIntoInputPorts(
                objectCount,
                new[] { new Edge(0, 1, "A", "A"), new Edge(0, 2, "A", "B") }.Concat(edges).ToArray())
            select (wiring, EnsureDifferent(wiring, Permute(wiring, swaps)));

        /// <summary>
        /// 顶层对象各带一个嵌套端口。边的来源在"顶层自身"与"其嵌套端口"之间随机，
        /// 但**第一条边强制源自嵌套端口**——P2 的突变体断言要求该情形必然存在，不能靠概率。
        /// </summary>
        static Gen<NestedGraph> NestedGraphGen =>
            from objectCount in Gen.Int[2, 6]
            from edges in EdgeGen.Array[1, 12]
            from nestedFlags in Gen.Bool.Array[1, 12]
            select new NestedGraph(objectCount, edges, nestedFlags);

        /// <summary>保证两个排列确实不同：随机排列与原序相同时改用反序。</summary>
        static Gen<(WireGraphResult Original, WireGraphResult Shuffled)> ShuffledResultGen =>
            from objectCount in Gen.Int[2, 8]
            from edges in EdgeGen.Array[1, 12]
            from fieldCount in Gen.Int[0, 5]
            from swaps in Gen.Int[0, 31].Array[1, 12]
            select MakeShuffledPair(objectCount, edges, fieldCount, swaps);

        // ------------------------------------------------------------ 构造

        static InputPortSources[] GroupIntoInputPorts(int objectCount, Edge[] edges)
        {
            // GroupBy 按键首次出现的顺序返回分组，组内亦保持原顺序，因而无需自己维护插入序。
            return edges
                .GroupBy(edge => (Object: ObjectId(edge.To % objectCount), Port: edge.ToPort))
                .Select(group => new InputPortSources
                {
                    InputPort = new Endpoint { ObjectId = group.Key.Object, PortName = group.Key.Port },
                    Sources = group.Select(edge => new Endpoint
                    {
                        ObjectId = ObjectId(edge.From % objectCount),
                        PortName = edge.FromPort,
                    }).ToArray(),
                })
                .ToArray();
        }

        static (WireGraphResult Original, WireGraphResult Shuffled) MakeShuffledPair(
            int objectCount, Edge[] edges, int fieldCount, int[] swaps)
        {
            WireObject[] objects = Enumerable.Range(0, objectCount)
                .Select(index => new WireObject
                {
                    Id = ObjectId(index),
                    Name = $"o{index}",
                    Inputs = new[] { new PortInfo { Name = "In", NickName = "I", TypeName = "T" } },
                }).ToArray();
            Wire[] wires = edges.Select(edge => new Wire
            {
                From = new Endpoint { ObjectId = ObjectId(edge.From % objectCount), PortName = edge.FromPort },
                To = new Endpoint { ObjectId = ObjectId(edge.To % objectCount), PortName = edge.ToPort },
            }).ToArray();
            string[] fields = Vocabulary.Take(fieldCount).ToArray();

            // 打乱那一份用深拷贝的元素：两份若共享同一批实例，`Apply` 日后一旦改动元素本身
            // （而不只是重排数组），先处理的那一份就会顺手把另一份也改了，分叉从此被掩盖。
            return (
                new WireGraphResult { Objects = objects, Wires = wires, UnavailableFields = fields },
                new WireGraphResult
                {
                    // 顺序先定完再克隆：EnsureDifferent 靠引用比较判断排列是否真的发生，
                    // 先克隆会让引用必然不等，它就再也拦不住"排列没发生"这件事了。
                    Objects = EnsureDifferent(objects, Permute(objects, swaps)).Select(item => Clone(item)).ToArray(),
                    Wires = EnsureDifferent(wires, Permute(wires, swaps)).Select(wire => Clone(wire)).ToArray(),
                    UnavailableFields = fields.Reverse().ToArray(),
                });
        }

        static string[] Vocabulary => new[]
        {
            UnavailableFieldPath.WireGraphObjectCategory,
            UnavailableFieldPath.WireGraphObjectSubCategory,
            UnavailableFieldPath.PurposeText,
            UnavailableFieldPath.Libraries,
            UnavailableFieldPath.UnitLibraryIds,
        };

        /// <summary>排列与原序撞上时改用反序，让"两个排列不同"成为生成器的保证而非概率事件。</summary>
        static T[] EnsureDifferent<T>(T[] original, T[] permuted)
        {
            if (original.Length < 2) return permuted;
            for (int i = 0; i < original.Length; i++)
            {
                if (!ReferenceEquals(original[i], permuted[i])) return permuted;
            }

            return original.Reverse().ToArray();
        }

        static T[] Permute<T>(T[] source, int[] swaps)
        {
            T[] result = (T[])source.Clone();
            if (result.Length < 2) return result;

            for (int i = 0; i < swaps.Length; i++)
            {
                int a = swaps[i] % result.Length;
                int b = (swaps[i] / result.Length + i + 1) % result.Length;
                (result[a], result[b]) = (result[b], result[a]);
            }

            return result;
        }

        static WireObject Clone(WireObject item) => new WireObject
        {
            Id = item.Id,
            ComponentGuid = item.ComponentGuid,
            LibraryId = item.LibraryId,
            Name = item.Name,
            Kind = item.Kind,
            Category = item.Category,
            SubCategory = item.SubCategory,
            X = item.X,
            Y = item.Y,
            Inputs = item.Inputs.Select(port => Clone(port)).ToArray(),
            Outputs = item.Outputs.Select(port => Clone(port)).ToArray(),
        };

        static PortInfo Clone(PortInfo port) => new PortInfo
        {
            Name = port.Name,
            NickName = port.NickName,
            TypeName = port.TypeName,
            Sources = port.Sources.Select(source => Clone(source)).ToArray(),
        };

        static Wire Clone(Wire wire) => new Wire { From = Clone(wire.From), To = Clone(wire.To) };

        static Endpoint Clone(Endpoint endpoint)
            => new Endpoint { ObjectId = endpoint.ObjectId, PortName = endpoint.PortName };

        static Edge Ascending(Edge edge, int objectCount)
        {
            int from = edge.From % objectCount;
            int to = edge.To % objectCount;
            return from <= to
                ? new Edge(from, to, edge.FromPort, edge.ToPort)
                : new Edge(to, from, edge.ToPort, edge.FromPort);
        }

        // ------------------------------------------------------------ 突变体

        /// <summary>与产品实现同样走一遍输入端口，只把去重那一步拿掉。</summary>
        static WireKey[] MutantBuildWithoutDedup(InputPortSources[] inputPorts)
        {
            var wires = new List<WireKey>();
            foreach (InputPortSources port in inputPorts)
            {
                foreach (Endpoint source in port.Sources)
                {
                    wires.Add(new WireKey(
                        source.ObjectId, source.PortName, port.InputPort.ObjectId, port.InputPort.PortName));
                }
            }

            return wires.ToArray();
        }

        /// <summary>照搬产品实现的去重，但每条连接同时从来源侧与去向侧各发射一次。</summary>
        static WireKey[] MutantBuildBothDirections(InputPortSources[] inputPorts)
        {
            var wires = new List<WireKey>();
            var seen = new HashSet<WireKey>();
            foreach (InputPortSources port in inputPorts)
            {
                foreach (Endpoint source in port.Sources)
                {
                    var forward = new WireKey(
                        source.ObjectId, source.PortName, port.InputPort.ObjectId, port.InputPort.PortName);
                    var backward = new WireKey(
                        port.InputPort.ObjectId, port.InputPort.PortName, source.ObjectId, source.PortName);
                    if (seen.Add(forward)) wires.Add(forward);
                    if (seen.Add(backward)) wires.Add(backward);
                }
            }

            return wires.ToArray();
        }

        static Endpoint MutantNormalizeToPortItself(Guid sourcePortId, string sourcePortName, Guid? topLevelOwnerId)
        {
            return new Endpoint { ObjectId = sourcePortId, PortName = sourcePortName ?? "" };
        }

        // ------------------------------------------------------------ 辅助

        readonly record struct Edge(int From, int To, string FromPort, string ToPort);

        /// <summary>
        /// 连线身份用元组而非拼接字符串：端口名里可以出现任何字符，
        /// 拼接一旦选错分隔符就会把两条不同的线判成同一条。
        /// </summary>
        readonly record struct WireKey(Guid FromId, string FromPort, Guid ToId, string ToPort);

        sealed class NestedGraph
        {
            public NestedGraph(int objectCount, Edge[] edges, bool[] nestedFlags)
            {
                ObjectCount = objectCount;
                Edges = edges;
                NestedFlags = nestedFlags;
            }

            public int ObjectCount { get; }

            public Edge[] Edges { get; }

            public bool[] NestedFlags { get; }

            /// <summary>第一条边强制源自嵌套端口，其余随机。</summary>
            public bool IsNestedSource(int index) => index == 0 || NestedFlags[index % NestedFlags.Length];
        }

        static WireGraphResult BuildNested(NestedGraph graph, Func<Guid, string, Guid?, Endpoint> normalize)
        {
            var inputPorts = new List<InputPortSources>();
            for (int i = 0; i < graph.Edges.Length; i++)
            {
                Edge edge = graph.Edges[i];
                Guid owner = ObjectId(edge.From % graph.ObjectCount);
                Guid portId = graph.IsNestedSource(i) ? NestedPortId(edge.From % graph.ObjectCount) : owner;

                inputPorts.Add(new InputPortSources
                {
                    InputPort = new Endpoint { ObjectId = ObjectId(edge.To % graph.ObjectCount), PortName = edge.ToPort },
                    Sources = new[] { normalize(portId, edge.FromPort, owner) },
                });
            }

            return new WireGraphResult
            {
                Source = WireGraphSource.ArchiveFile,
                Objects = Enumerable.Range(0, graph.ObjectCount)
                    .Select(index => new WireObject { Id = ObjectId(index), Name = $"o{index}" }).ToArray(),
                Wires = WireBuilder.Build(inputPorts.ToArray()),
            };
        }

        static IEnumerable<WireKey> ExpectedConnections(InputPortSources[] inputPorts)
        {
            return Canonical(inputPorts
                .SelectMany(port => port.Sources.Select(source => new WireKey(
                    source.ObjectId, source.PortName, port.InputPort.ObjectId, port.InputPort.PortName)))
                .Distinct()
                .ToArray());
        }

        /// <summary>与 <see cref="WireGraphOrdering"/> 相同的全序数键，供期望集与产出集逐条比对。</summary>
        static IEnumerable<WireKey> Canonical(WireKey[] keys)
        {
            return keys
                .OrderBy(key => key.FromId.ToString("D"), StringComparer.Ordinal)
                .ThenBy(key => key.FromPort, StringComparer.Ordinal)
                .ThenBy(key => key.ToId.ToString("D"), StringComparer.Ordinal)
                .ThenBy(key => key.ToPort, StringComparer.Ordinal);
        }

        static WireKey ToKey(Wire wire)
            => new WireKey(wire.From.ObjectId, wire.From.PortName, wire.To.ObjectId, wire.To.PortName);

        static Guid ObjectId(int index) => new Guid($"000000{index:D2}-0000-0000-0000-000000000000");

        static Guid NestedPortId(int ownerIndex) => new Guid($"000000{ownerIndex:D2}-0000-0000-0000-0000000000ff");
    }
}
