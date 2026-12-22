// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Canvas;
using AiMo.Common.Operations;
using Grasshopper.Kernel;
using Grasshopper.Kernel.Special;
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>
    /// 活画布的连线拓扑（tasks 5.1–5.9）。一次调用交出整张图，不需要逐组件二次往返。
    ///
    /// 与离线归档路径共用 <c>AiMo.Common.Canvas</c> 的 DTO 与纯核构建器，
    /// **不复制第二份实现** —— 两条 lane 各写一套发射逻辑，迟早会在某个边角上给出不同的图。
    /// </summary>
    sealed class GhWireGraphOperations : OperationGroup<GhOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.GhDocument;

        protected override void Register()
        {
            Add<NoParameters, WireGraphResult>(
                "gh_get_wire_graph", "1.0.0", OperationMutability.ReadOnly, GetWireGraph);
        }

        public sealed class NoParameters
        {
        }

        /// <summary>
        /// ⛔ 只读，且**绝不触发解算**：调用路径里不得出现 <c>NewSolution</c> / <c>ScheduleSolution</c> /
        /// <c>ExpireSolution</c> / <c>ExpireSolutionObject</c> / <c>CollectData</c> / <c>ComputeData</c>。
        /// 拿一张拓扑图不该改变文档的解算状态——那会让"读"变成"写"，且用户看不见是谁干的。
        /// 仓内有守卫扫这条路径的源码。
        ///
        /// ⛔ **不自动拉起 GH**：与官方一致走"只取不建"，目标解析层没给出画布就如实失败。
        ///
        /// ⚠ 这里**不判 <c>Document</c> 是否为空**。画布未打开时由目标解析层先行拒绝，
        /// 它给的是 <c>TargetDocumentNotFound</c>；handler 再判一次只会把那个准确的码
        /// 盖成 <c>OperationExecutionFailed</c>（<c>OperationHost</c> 对 handler 异常一律这么记），
        /// 调用方于是从"这个会话没有画布"退化成"这个操作失败了"。
        /// </summary>
        static WireGraphResult GetWireGraph(GhOperationContext context, NoParameters parameters)
        {
            WireGraphResult result = Capture(context);
            WireGraphPayloadBudget.Clamp(result);

            // 取消发生在发布之前：宁可什么都不给，也不给半张图——
            // 半张图与"这块画布就是这样"在调用方那侧长得一模一样。
            context.Cancellation.ThrowIfCancellationRequested();
            return result;
        }

        /// <summary>
        /// 完整、已排序、**未经载荷预算裁剪**的连线图。语义锚点（<c>GhAnchorOperations</c>）用它算连线签名 ——
        /// 签名必须看见全部连线，裁剪过的图会让同一对象的签名随画布大小变化。同一份采集，不另写第二套遍历。
        /// </summary>
        internal static WireGraphResult Capture(GhOperationContext context)
        {
            GH_Document document = context.Document;

            context.Cancellation.ThrowIfCancellationRequested();

            // 一次性拷进数组再处理。GH 的对象集合在遍历期间可能被别处改动，
            // 重复枚举既慢又可能读到半个状态。
            IGH_DocumentObject[] objects = document.Objects.ToArray();

            context.Cancellation.ThrowIfCancellationRequested();

            var wireObjects = new List<WireObject>(objects.Length);
            var inputPorts = new List<InputPortSources>();

            foreach (IGH_DocumentObject item in objects)
            {
                context.Cancellation.ThrowIfCancellationRequested();

                wireObjects.Add(ReadObject(item));
                CollectInputPorts(item, inputPorts, context);
            }

            var result = new WireGraphResult
            {
                Source = WireGraphSource.LiveDocument,
                Objects = wireObjects.ToArray(),
                Wires = WireBuilder.Build(inputPorts.ToArray()),
            };

            WireGraphOrdering.Apply(result);
            return result;
        }

        // ------------------------------------------------------------ 对象

        static WireObject ReadObject(IGH_DocumentObject item)
        {
            PointF pivot = item.Attributes?.Pivot ?? PointF.Empty;

            return new WireObject
            {
                Id = item.InstanceGuid,
                ComponentGuid = item.ComponentGuid,
                LibraryId = LibraryOf(item),
                Name = item.Name ?? "",
                Kind = ClassifyKind(item),

                // 这两个是活对象属性，归档不持久化 —— 因而在线可得、离线恒空。
                // 那是块 E 登记在案的已知双源差异，不是缺陷。
                Category = item.Category ?? "",
                SubCategory = item.SubCategory ?? "",
                X = pivot.X,
                Y = pivot.Y,
                Inputs = InputPortsOf(item),
                Outputs = OutputPortsOf(item),
            };
        }

        /// <summary>
        /// 对象的库归属。归档侧读的是 <c>Object</c> 外层的 <c>Lib</c>，活文档这边只能问组件服务器。
        ///
        /// ⛔ 为 <see cref="Guid.Empty"/> **只表示查不到库归属，绝不表示"原生"** ——
        /// 部分求解器由宿主内置登记，同样没有库记录，而它们恰恰是最难用代码替代的东西。
        /// ⚠ 查库不能让整次读取失败：一个装坏了的插件不该把整张拓扑图拖垮，查不到就留空。
        /// </summary>
        static Guid LibraryOf(IGH_DocumentObject item)
        {
            try
            {
                GH_AssemblyInfo assembly = global::Grasshopper.Instances.ComponentServer.FindAssemblyByObject(item);
                return assembly?.Id ?? Guid.Empty;
            }
            catch (Exception)
            {
                return Guid.Empty;
            }
        }

        /// <summary>
        /// 判定顺序与官方逐字一致：滑杆 → 组件 → 参数 → 其余。
        /// ⚠ 顺序不能调换：<c>GH_NumberSlider</c> 本身就是 <c>IGH_Param</c>，
        /// 先问参数的话滑杆永远归不到自己那一类。
        /// </summary>
        static string ClassifyKind(IGH_DocumentObject item)
        {
            if (item is GH_NumberSlider) return WireObjectKind.Slider;
            if (item is IGH_Component) return WireObjectKind.Component;
            if (item is IGH_Param) return WireObjectKind.Param;
            return WireObjectKind.Other;
        }

        static PortInfo[] InputPortsOf(IGH_DocumentObject item)
            => item is IGH_Component component
                ? component.Params.Input.Select(Describe).ToArray()
                : Array.Empty<PortInfo>();

        static PortInfo[] OutputPortsOf(IGH_DocumentObject item)
        {
            if (item is IGH_Component component) return component.Params.Output.Select(Describe).ToArray();

            // standalone param 自己就是它的输出口。
            return item is IGH_Param param ? new[] { Describe(param) } : Array.Empty<PortInfo>();
        }

        static PortInfo Describe(IGH_Param param) => new PortInfo
        {
            Name = param.Name ?? "",
            NickName = param.NickName ?? "",
            TypeName = param.TypeName ?? "",
            Sources = Array.Empty<Endpoint>(),
        };

        // ------------------------------------------------------------ 连线

        /// <summary>
        /// 入边有两个来源，都要收：
        /// <list type="number">
        /// <item>组件的 <c>Params.Input</c>。</item>
        /// <item>standalone <c>IGH_Param</c> **自身**的 <c>Sources</c>。</item>
        /// </list>
        ///
        /// 🔴 第 ② 条是**刻意偏离官方 GH1 的一处**（Boss 定案 2026-08-07，proposal 已登记）。
        /// 官方给 standalone param 的 inputs 塞空数组，它们的入边一条都进不了结果，
        /// 却又保留了同一批对象的 outputs——一半清空一半保留，是分支写漏的形状。
        /// 实测代价：三份真实画布上会丢 2.8% / 13.7% / 19.6% 的连线，而丢的正是
        /// Panel、Curve 容器、Graph Mapper 这类语义密度最高的节点的入边。
        /// ⛔ 离线路径（4.4）已经这么做了，这里不做双源一致性当场破。
        /// </summary>
        static void CollectInputPorts(
            IGH_DocumentObject item, List<InputPortSources> inputPorts, GhOperationContext context)
        {
            if (item is IGH_Component component)
            {
                foreach (IGH_Param param in component.Params.Input)
                {
                    context.Cancellation.ThrowIfCancellationRequested();
                    AddPort(inputPorts, item.InstanceGuid, param, context);
                }

                return;
            }

            if (item is IGH_Param standalone)
            {
                AddPort(inputPorts, item.InstanceGuid, standalone, context);
            }
        }

        static void AddPort(
            List<InputPortSources> inputPorts, Guid ownerId, IGH_Param param, GhOperationContext context)
        {
            IList<IGH_Param> sources = param.Sources;
            if (sources == null || sources.Count == 0) return;

            var endpoints = new List<Endpoint>(sources.Count);
            foreach (IGH_Param source in sources)
            {
                context.Cancellation.ThrowIfCancellationRequested();
                endpoints.Add(EndpointNormalizer.Normalize(
                    source.InstanceGuid, source.Name ?? "", TopLevelOwnerOf(source)));
            }

            inputPorts.Add(new InputPortSources
            {
                InputPort = new Endpoint { ObjectId = ownerId, PortName = param.Name ?? "" },
                Sources = endpoints.ToArray(),
            });
        }

        /// <summary>
        /// 嵌在组件里的端口要抬到顶层对象，否则端点会指向一个不在 <c>Objects</c> 里的标识。
        /// 自指时（顶层就是它自己）回落，不视为找不到。
        /// </summary>
        static Guid? TopLevelOwnerOf(IGH_Param source)
        {
            IGH_DocumentObject top = source.Attributes?.GetTopLevel?.DocObject;

            return top == null || ReferenceEquals(top, source) ? (Guid?)null : top.InstanceGuid;
        }
    }
}
