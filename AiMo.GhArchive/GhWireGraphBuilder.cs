// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using AiMo.Common.Canvas;
using GH_IO.Serialization;
using GH_IO.Types;

namespace AiMo.GhArchive
{
    /// <summary>
    /// 把归档的 chunk 树映射成 lane 中立的 <see cref="WireGraphResult"/>。
    ///
    /// 布局按真实 <c>.gh</c> 实测写，不按还原假设写。要点：
    /// <list type="bullet">
    /// <item>位置在 <c>Container/Attributes/Pivot</c>（<c>gh_drawing_pointf</c>）。</item>
    /// <item>组件的入边在 <c>Container/param_input</c> 子块里，按 <c>SourceCount</c> 读索引化的 <c>Source</c>；
    /// <c>SourceCount == 0</c> 时**根本不写** <c>Source</c> 项。</item>
    /// <item>standalone param 的入边写在 <c>Container</c> **直属**的 <c>Source</c> 上，不在子块里。</item>
    /// <item><c>param_output</c> 里没有 <c>Source</c>（实测 0 项）—— 归档层面同样只从输入侧记录连接。</item>
    /// </list>
    /// </summary>
    public static class GhWireGraphBuilder
    {
        /// <summary>
        /// 在线路径按 <c>GH_NumberSlider</c> → <c>IGH_Component</c> → <c>IGH_Param</c> 逐层 <c>IsAssignableFrom</c> 判定。
        /// 归档里没有类型对象，滑杆只能靠这个类型 GUID 认出来。
        /// </summary>
        static readonly Guid NumberSliderComponentGuid = new Guid("57da07bd-ecab-415d-9d86-af36d7073abc");

        /// <summary>离线来源下永远填不出的字段。空值与不可得是两件事，这里给出后者。</summary>
        static string[] ArchiveUnavailableFields => new[]
        {
            UnavailableFieldPath.WireGraphObjectCategory,
            UnavailableFieldPath.WireGraphObjectSubCategory,
            UnavailableFieldPath.WireGraphInputTypeName,
            UnavailableFieldPath.WireGraphOutputTypeName,
        };

        public static WireGraphResult Build(GH_Archive archive)
        {
            if (archive == null) throw new ArgumentNullException(nameof(archive));

            GH_IChunk[] objects = DefinitionObjects(archive);
            PortIndex ports = IndexPorts(objects);

            var wireObjects = new List<WireObject>();
            var inputPorts = new List<InputPortSources>();

            foreach (GH_IChunk item in objects)
            {
                GH_IChunk? container = Child(item, "Container");
                if (container == null) continue;

                Guid instanceId = GuidOf(container, "InstanceGuid");
                wireObjects.Add(ReadObject(item, container, instanceId));
                inputPorts.AddRange(ReadInputPorts(container, instanceId, ports));
            }

            var result = new WireGraphResult
            {
                Source = WireGraphSource.ArchiveFile,
                Objects = wireObjects.ToArray(),
                Wires = WireBuilder.Build(inputPorts.ToArray()),
                UnavailableFields = ArchiveUnavailableFields,
            };

            WireGraphOrdering.Apply(result);
            WireGraphPayloadBudget.Clamp(result);
            return result;
        }

        // ------------------------------------------------------------ 对象

        static WireObject ReadObject(GH_IChunk item, GH_IChunk container, Guid instanceId)
        {
            GH_IChunk? attributes = Child(container, "Attributes");
            (float x, float y) = ReadPivot(attributes);

            return new WireObject
            {
                Id = instanceId,
                ComponentGuid = GuidOf(item, "GUID"),

                // 外层 `Lib` 只在非核心库的对象上出现（实测 110 个里 2 个）。
                // ⛔ 为空**只表示归档没记库归属**，绝不表示"原生"——部分求解器由宿主内置登记，同样没有库记录。
                LibraryId = GuidOf(item, "Lib"),
                Name = StringOf(item, "Name"),
                Kind = ClassifyKind(container, GuidOf(item, "GUID")),
                X = x,
                Y = y,
                Inputs = ReadPortInfos(InputPorts(container)),
                Outputs = ReadOutputPortInfos(container, ClassifyKind(container, GuidOf(item, "GUID"))),
            };
        }

        /// <summary>
        /// ⚠ 这是**推断**，不是在线判定的等价实现，块 E 须把它登记为已知双源差异。
        /// 在线看的是 .NET 类型，归档里只有结构；新出现的电池形态会落到 <c>Other</c> 而不会报错。
        /// </summary>
        static string ClassifyKind(GH_IChunk container, Guid componentGuid)
        {
            if (componentGuid == NumberSliderComponentGuid) return WireObjectKind.Slider;

            if (HasChild(container, "param_input")
                || HasChild(container, "param_output")
                || HasChild(container, "ParameterData"))
            {
                return WireObjectKind.Component;
            }

            if (HasChild(container, "PersistentData")
                || HasChild(container, "PanelProperties")
                || HasChild(container, "LocalGraph"))
            {
                return WireObjectKind.Param;
            }

            return WireObjectKind.Other;
        }

        /// <summary>
        /// 🔴 归档有**两种互不相干的端口序列化形态**，读一种就会静默丢掉另一种的全部连线：
        /// <list type="number">
        /// <item>固定端口的组件 → <c>Container/param_input</c> 与 <c>Container/param_output</c>。</item>
        /// <item>可变端口的组件（Merge、算术类等）→ <c>Container/ParameterData/InputParam</c> 与
        /// <c>.../OutputParam</c>，同样带 <c>Source</c> / <c>SourceCount</c> / <c>InstanceGuid</c> / <c>Name</c>。</item>
        /// </list>
        /// 只读第一种时，大画布样本 1022 条 <c>param_input</c> 边里有 98 条的来源在第二种形态的输出端口上，
        /// 会被误判成"来源不存在"而当悬空边清掉——**结果照样是一张看起来完整的图**，
        /// 只是少了一批边，从产出上完全看不出来。第二种形态的入边则一条都读不到。
        /// </summary>
        static IEnumerable<GH_IChunk> InputPorts(GH_IChunk container)
            => Children(container, "param_input").Concat(ParameterDataPorts(container, "InputParam"));

        static IEnumerable<GH_IChunk> OutputPorts(GH_IChunk container)
            => Children(container, "param_output").Concat(ParameterDataPorts(container, "OutputParam"));

        static IEnumerable<GH_IChunk> AllPorts(GH_IChunk container)
            => InputPorts(container).Concat(OutputPorts(container));

        static IEnumerable<GH_IChunk> ParameterDataPorts(GH_IChunk container, string chunkName)
        {
            GH_IChunk? parameterData = Child(container, "ParameterData");
            return parameterData == null ? Enumerable.Empty<GH_IChunk>() : Children(parameterData, chunkName);
        }

        /// <summary>
        /// standalone param **自己就是它的输出口** —— 它没有 <c>param_output</c> 也没有
        /// <c>ParameterData/OutputParam</c> 子块，端口事实直接写在 <c>Container</c> 上。
        ///
        /// 🔴 漏掉这一步会造成一处**双源不一致**：在线路径照官方给这类对象补了一个输出端口，
        /// 离线却是空数组。它不影响 `Objects`/`Wires` 集合（所以两边的拓扑对比照样全等），
        /// 只在端口总数上差出来——本样本 27 个（`Param` 13 + `Slider` 14），是块 E 逐条比对时才现形的。
        /// </summary>
        static PortInfo[] ReadOutputPortInfos(GH_IChunk container, string kind)
        {
            PortInfo[] declared = ReadPortInfos(OutputPorts(container));
            if (declared.Length > 0) return declared;

            // ⛔ 判据必须是 Kind，不能是"没有端口子块"——group / Scribble / Sketch 同样没有端口子块，
            //    但它们**不是** param，给它们补一个输出口会凭空造出 54 个不存在的端口（实测踩过）。
            if (kind != WireObjectKind.Param && kind != WireObjectKind.Slider) return declared;

            return new[]
            {
                new PortInfo
                {
                    Name = StringOf(container, "Name"),
                    NickName = StringOf(container, "NickName"),
                    TypeName = "",
                    Sources = Array.Empty<Endpoint>(),
                },
            };
        }

        static PortInfo[] ReadPortInfos(IEnumerable<GH_IChunk> ports)
        {
            return ports
                .OrderBy(port => port.Index)
                .Select(port => new PortInfo
                {
                    Name = StringOf(port, "Name"),
                    NickName = StringOf(port, "NickName"),

                    // TypeName 归档不持久化,见 UnavailableFieldPath.WireGraphInputTypeName。
                    // 留空串是 F3 要求的"非空默认值 + UnavailableFields"表达，不是"这个端口没有类型"。
                    TypeName = "",
                    Sources = Array.Empty<Endpoint>(),
                })
                .ToArray();
        }

        // ------------------------------------------------------------ 连线

        /// <summary>
        /// 入边有**两个来源位置**，都要读：
        /// <list type="number">
        /// <item>组件的端口子块（<c>param_input</c> 或 <c>ParameterData/InputParam</c>）。</item>
        /// <item>standalone param **自身** —— 它没有输入端口子块，入边直接写在 <c>Container</c> 直属的 <c>Source</c> 上。</item>
        /// </list>
        ///
        /// 🔴 第 ② 条是**刻意偏离官方 GH1 的一处**（Boss 定案 2026-08-07，proposal 已登记）。
        /// 官方给 standalone <c>IGH_Param</c> 的 inputs 直接塞空数组，那些入边一条都进不了它的结果 ——
        /// 但它同时**保留了这些对象的 outputs**，一半清空一半保留，是分支写漏的形状而非设计的形状。
        /// 代价实测：三份真实画布上会丢掉 2.8% / 13.7% / 19.6% 的连线，
        /// 而丢的正是 Panel、Curve 容器、Graph Mapper 这类**语义密度最高**的节点的入边，
        /// 拓扑因此不闭合，出度统计与连通分量分块全被带偏。
        /// ⛔ 在线路径（5.4）必须做同样的事，只改一边双源一致性当场破。
        /// </summary>
        static IEnumerable<InputPortSources> ReadInputPorts(GH_IChunk container, Guid ownerId, PortIndex ports)
        {
            Endpoint[] ownSources = NormalizeSources(container, ports);
            if (ownSources.Length > 0)
            {
                yield return new InputPortSources
                {
                    // standalone param 自己就是那个输入端口，端口名取对象自身的名字（与在线的 param.Name 对应）。
                    InputPort = new Endpoint { ObjectId = ownerId, PortName = StringOf(container, "Name") },
                    Sources = ownSources,
                };
            }

            foreach (GH_IChunk port in InputPorts(container))
            {
                Endpoint[] sources = NormalizeSources(port, ports);
                if (sources.Length == 0) continue;

                yield return new InputPortSources
                {
                    InputPort = new Endpoint { ObjectId = ownerId, PortName = StringOf(port, "Name") },
                    Sources = sources,
                };
            }
        }

        /// <summary>
        /// 按 <c>SourceCount</c> 读索引化的 <c>Source</c>。计数与实际项数不符时以**实际读到的**为准——
        /// 少读会静默丢边，而多报的计数没有对应数据可读。
        /// </summary>
        static Endpoint[] NormalizeSources(GH_IChunk node, PortIndex ports)
        {
            return SourcesOf(node)
                .Select(sourceId => EndpointNormalizer.Normalize(
                    sourceId, ports.NameOf(sourceId), ports.OwnerOf(sourceId)))
                .ToArray();
        }

        static IEnumerable<Guid> SourcesOf(GH_IChunk port)
        {
            return Items(port).Where(item => item.Name == "Source").OrderBy(item => item.Index).Select(item => item._guid);
        }

        // ------------------------------------------------------------ chunk 辅助

        /// <summary>
        /// 归档的 <c>Source</c> 只写源端口的 <c>InstanceGuid</c>，**不写它的名字**，
        /// 而端点要的是「对象标识 + 端口名」。所以先把全文档的端口过一遍，
        /// 建出 id → 名字 与 id → 顶层归属两张表；少了名字那张，<c>From</c> 的端口名会全是空串，
        /// 拓扑里"从哪个输出口出来"这件事就丢了。
        ///
        /// 两类端口都要收：组件内嵌的 <c>param_*</c>，以及**顶层对象自身**——
        /// 滑杆这类 standalone param 没有 <c>param_output</c> 子块，它自己就是那个源端口。
        /// </summary>
        static PortIndex IndexPorts(GH_IChunk[] objects)
        {
            var nameOfPort = new Dictionary<Guid, string>();
            var ownerOfPort = new Dictionary<Guid, Guid>();

            foreach (GH_IChunk item in objects)
            {
                GH_IChunk? container = Child(item, "Container");
                if (container == null) continue;

                Guid instanceId = GuidOf(container, "InstanceGuid");
                if (instanceId != Guid.Empty) nameOfPort[instanceId] = StringOf(container, "Name");

                foreach (GH_IChunk port in AllPorts(container))
                {
                    Guid portId = GuidOf(port, "InstanceGuid");
                    if (portId == Guid.Empty) continue;

                    nameOfPort[portId] = StringOf(port, "Name");
                    ownerOfPort[portId] = instanceId;
                }
            }

            return new PortIndex(nameOfPort, ownerOfPort);
        }

        /// <summary>端口的名字与顶层归属。查不到就如实给空/无归属，不猜。</summary>
        sealed class PortIndex
        {
            readonly Dictionary<Guid, string> nameOfPort;
            readonly Dictionary<Guid, Guid> ownerOfPort;

            public PortIndex(Dictionary<Guid, string> nameOfPort, Dictionary<Guid, Guid> ownerOfPort)
            {
                this.nameOfPort = nameOfPort;
                this.ownerOfPort = ownerOfPort;
            }

            public string NameOf(Guid portId) => nameOfPort.TryGetValue(portId, out string? name) ? name : "";

            public Guid? OwnerOf(Guid portId) => ownerOfPort.TryGetValue(portId, out Guid owner) ? owner : null;
        }

        static GH_IChunk[] DefinitionObjects(GH_Archive archive)
        {
            GH_IChunk? root = archive.GetRootNode;
            GH_IChunk? definition = root == null ? null : Child(root, "Definition");
            GH_IChunk? objects = definition == null ? null : Child(definition, "DefinitionObjects");

            return objects == null
                ? Array.Empty<GH_IChunk>()
                : Chunks(objects).Where(chunk => chunk.Name == "Object").ToArray();
        }

        static (float X, float Y) ReadPivot(GH_IChunk? attributes)
        {
            if (attributes == null) return (0f, 0f);

            GH_Item? pivot = Items(attributes).FirstOrDefault(item => item.Name == "Pivot");
            if (pivot == null) return (0f, 0f);

            return (pivot._drawing_pointf.X, pivot._drawing_pointf.Y);
        }

        static IEnumerable<GH_IChunk> Chunks(GH_IChunk node)
            => node.Chunks?.Cast<GH_IChunk>() ?? Enumerable.Empty<GH_IChunk>();

        static IEnumerable<GH_Item> Items(GH_IChunk node)
            => node.Items?.Cast<GH_Item>() ?? Enumerable.Empty<GH_Item>();

        static IEnumerable<GH_IChunk> Children(GH_IChunk node, string name)
            => Chunks(node).Where(chunk => chunk.Name == name);

        static GH_IChunk? Child(GH_IChunk node, string name) => Children(node, name).FirstOrDefault();

        static bool HasChild(GH_IChunk node, string name) => Child(node, name) != null;

        static Guid GuidOf(GH_IChunk node, string name)
            => Items(node).FirstOrDefault(item => item.Name == name)?._guid ?? Guid.Empty;

        static string StringOf(GH_IChunk node, string name)
            => Items(node).FirstOrDefault(item => item.Name == name)?._string ?? "";
    }
}
