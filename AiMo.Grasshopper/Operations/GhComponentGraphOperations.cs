// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Grasshopper;
using Grasshopper.Kernel;
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>组件与连线(6 条)。所有画布变更都在这里落地,由咽喉点统一包 undo 与 EffectSet。</summary>
    sealed class GhComponentGraphOperations : OperationGroup<GhOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.GhDocument;

        // —— 参数 / 结果 ——

        public sealed class InstanceParameters
        {
            public Guid InstanceId { get; set; }
        }

        public sealed class PortInfo
        {
            public int Index { get; set; }
            public string Name { get; set; } = "";
            public string NickName { get; set; } = "";
            public string TypeName { get; set; } = "";
            public int DataCount { get; set; }

            /// <summary>已连上的对端端口。输入看源,输出看去向。</summary>
            public ComponentPortRef[] Connections { get; set; } = Array.Empty<ComponentPortRef>();
        }

        public sealed class ComponentInfoResult
        {
            public Guid InstanceId { get; set; }
            public Guid ComponentGuid { get; set; }
            public string Name { get; set; } = "";
            public string NickName { get; set; } = "";
            public double PivotX { get; set; }
            public double PivotY { get; set; }
            public bool Enabled { get; set; }
            public string[] RuntimeMessages { get; set; } = Array.Empty<string>();
            public PortInfo[] Inputs { get; set; } = Array.Empty<PortInfo>();
            public PortInfo[] Outputs { get; set; } = Array.Empty<PortInfo>();
        }

        /// <summary>
        /// 1.1.0 (host-integration 9.1, create rule): the type is named by <see cref="ComponentGuid"/> or
        /// <see cref="Name"/> (so neither is required on its own), and an omitted pivot is the host default,
        /// the canvas origin.
        /// </summary>
        public sealed class AddComponentParameters
        {
            /// <summary>组件类型 GUID。与 <see cref="Name"/> 二选一。</summary>
            public Guid? ComponentGuid { get; set; }
            public string Name { get; set; } = "";

            /// <summary>Canvas pivot. Omitted = 0.</summary>
            public double? PivotX { get; set; }

            /// <summary>Canvas pivot. Omitted = 0.</summary>
            public double? PivotY { get; set; }
            public string NickName { get; set; } = "";
        }

        public sealed class AddComponentResult
        {
            public Guid InstanceId { get; set; }
            public Guid ComponentGuid { get; set; }
        }

        public sealed class UpdateComponentParameters
        {
            public Guid InstanceId { get; set; }
            public string? NickName { get; set; }
            public double? PivotX { get; set; }
            public double? PivotY { get; set; }
            public bool? Enabled { get; set; }
        }

        public sealed class UpdateComponentResult
        {
            public bool Updated { get; set; }
        }

        public sealed class DeleteComponentParameters
        {
            public Guid[] InstanceIds { get; set; } = Array.Empty<Guid>();
        }

        public sealed class DeleteComponentResult
        {
            public int RemovedCount { get; set; }
        }

        public sealed class ConnectParameters
        {
            public GraphEdge[] Edges { get; set; } = Array.Empty<GraphEdge>();
        }

        public sealed class ConnectResult
        {
            public int EdgeCount { get; set; }
        }

        // —— 注册 ——

        protected override void Register()
        {
            Add<InstanceParameters, ComponentInfoResult>(
                "gh_get_component_info", "1.0.0", OperationMutability.ReadOnly,
                (context, parameters) => Describe(context.Require(parameters.InstanceId)));

            Add<AddComponentParameters, AddComponentResult>(
                "gh_add_component", "1.1.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    IGH_DocumentObject added = Add(context, parameters);
                    GhDocumentActivation.EnableThenNewSolution(context.Document);
                    return new AddComponentResult
                    {
                        InstanceId = added.InstanceGuid,
                        ComponentGuid = added.ComponentGuid,
                    };
                });

            Add<UpdateComponentParameters, UpdateComponentResult>(
                "gh_update_component", "1.0.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    bool changed = Update(context.Require(parameters.InstanceId), parameters);
                    if (changed) GhDocumentActivation.EnableThenNewSolution(context.Document);
                    return new UpdateComponentResult { Updated = changed };
                });

            Add<DeleteComponentParameters, DeleteComponentResult>(
                "gh_delete_component", "1.0.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    // 先整批解析:一个 id 打错就不该留下半批删除。
                    IGH_DocumentObject[] targets = parameters.InstanceIds
                        .Select(context.Require).ToArray();
                    if (targets.Length == 0)
                    {
                        throw new ArgumentException("'instanceIds' must contain at least one component.");
                    }
                    context.Document.RemoveObjects(targets, update: false);
                    GhDocumentActivation.EnableThenNewSolution(context.Document);
                    return new DeleteComponentResult { RemovedCount = targets.Length };
                });

            Add<ConnectParameters, ConnectResult>(
                "gh_connect_components", "1.0.0", OperationMutability.Mutating,
                (context, parameters) => Wire(context, parameters.Edges, connect: true));

            Add<ConnectParameters, ConnectResult>(
                "gh_disconnect_components", "1.0.0", OperationMutability.Mutating,
                (context, parameters) => Wire(context, parameters.Edges, connect: false));
        }

        // —— 实现 ——

        internal static IGH_DocumentObject Add(GhOperationContext context, AddComponentParameters parameters)
        {
            Guid componentGuid = parameters.ComponentGuid is Guid given && given != Guid.Empty
                ? given
                : ResolveByName(parameters.Name);

            IGH_DocumentObject created = Instances.ComponentServer.EmitObject(componentGuid)
                ?? throw new ArgumentException($"Component type {componentGuid} could not be instantiated.");

            created.CreateAttributes();
            created.Attributes.Pivot = new PointF((float)(parameters.PivotX ?? 0), (float)(parameters.PivotY ?? 0));
            if (!string.IsNullOrWhiteSpace(parameters.NickName))
            {
                created.NickName = parameters.NickName;
            }
            if (!context.Document.AddObject(created, update: false))
            {
                throw new InvalidOperationException($"The canvas rejected component {componentGuid}.");
            }
            return created;
        }

        static Guid ResolveByName(string name)
        {
            if (string.IsNullOrWhiteSpace(name))
            {
                throw new ArgumentException("Provide either 'componentGuid' or 'name'.");
            }
            IGH_ObjectProxy[] matches = Instances.ComponentServer.ObjectProxies
                .Where(p => p?.Desc != null
                    && string.Equals(p.Desc.Name, name, StringComparison.OrdinalIgnoreCase))
                .ToArray();
            if (matches.Length == 0)
            {
                throw new ArgumentException($"No component type named '{name}'.");
            }
            if (matches.Length > 1)
            {
                // 重名时"取第一个"会把一个完全陌生的组件放上画布,且看起来像成功了。
                throw new ArgumentException(
                    $"'{name}' matches {matches.Length} component types; pass 'componentGuid' to disambiguate.");
            }
            return matches[0].Guid;
        }

        static bool Update(IGH_DocumentObject item, UpdateComponentParameters parameters)
        {
            bool changed = false;
            if (parameters.NickName != null)
            {
                item.NickName = parameters.NickName;
                changed = true;
            }
            if (parameters.PivotX != null || parameters.PivotY != null)
            {
                PointF pivot = item.Attributes.Pivot;
                item.Attributes.Pivot = new PointF(
                    (float)(parameters.PivotX ?? pivot.X),
                    (float)(parameters.PivotY ?? pivot.Y));
                item.Attributes.ExpireLayout();
                changed = true;
            }
            if (parameters.Enabled != null && item is IGH_ActiveObject active)
            {
                active.Locked = !parameters.Enabled.Value;
                changed = true;
            }
            return changed;
        }

        /// <summary>
        /// 连线/断线。先**整批解析端口**再动手:一条边引用了不存在的端口时,
        /// 不该留下半张接好的图 —— 那种半成品比完全没连更难诊断。
        /// </summary>
        internal static ConnectResult Wire(GhOperationContext context, GraphEdge[] edges, bool connect)
        {
            if (edges == null || edges.Length == 0)
            {
                throw new ArgumentException("'edges' must contain at least one edge.");
            }
            if (edges.Length > CommonOperationDtos.BatchItemCap)
            {
                throw new ArgumentException(
                    $"'edges' has {edges.Length} items, over the {CommonOperationDtos.BatchItemCap} cap.");
            }

            var resolved = new List<(IGH_Param Source, IGH_Param Target)>();
            foreach (GraphEdge edge in edges)
            {
                context.ThrowIfCancelled();
                resolved.Add((
                    Port(context, edge.From, output: true),
                    Port(context, edge.To, output: false)));
            }

            foreach ((IGH_Param source, IGH_Param target) in resolved)
            {
                if (connect)
                {
                    target.AddSource(source);
                }
                else
                {
                    target.RemoveSource(source);
                }
            }
            GhDocumentActivation.EnableThenNewSolution(context.Document);
            return new ConnectResult { EdgeCount = resolved.Count };
        }

        static IGH_Param Port(GhOperationContext context, ComponentPortRef reference, bool output)
        {
            if (reference == null)
            {
                throw new ArgumentException("An edge is missing one of its endpoints.");
            }
            IGH_DocumentObject item = context.Require(reference.ComponentId);

            // 参数对象(Slider / Panel 等)本身就是端口,没有 Params 列表。
            if (item is IGH_Param parameter)
            {
                if (reference.PortIndex != 0)
                {
                    throw new ArgumentException(
                        $"{item.Name} is a parameter object; its only port index is 0.");
                }
                return parameter;
            }

            IGH_Component component = context.RequireComponent(reference.ComponentId);
            List<IGH_Param> ports = output ? component.Params.Output : component.Params.Input;
            if (reference.PortIndex < 0 || reference.PortIndex >= ports.Count)
            {
                throw new ArgumentException(
                    $"{item.Name} has {ports.Count} {(output ? "output" : "input")} port(s); index {reference.PortIndex} is out of range.");
            }
            return ports[reference.PortIndex];
        }

        internal static ComponentInfoResult Describe(IGH_DocumentObject item)
        {
            var result = new ComponentInfoResult
            {
                InstanceId = item.InstanceGuid,
                ComponentGuid = item.ComponentGuid,
                Name = item.Name ?? "",
                NickName = item.NickName ?? "",
                PivotX = item.Attributes?.Pivot.X ?? 0,
                PivotY = item.Attributes?.Pivot.Y ?? 0,
                Enabled = !(item is IGH_ActiveObject active && active.Locked),
            };

            if (item is IGH_ActiveObject messages)
            {
                result.RuntimeMessages = messages.RuntimeMessages(GH_RuntimeMessageLevel.Error)
                    .Concat(messages.RuntimeMessages(GH_RuntimeMessageLevel.Warning))
                    .ToArray();
            }
            if (item is IGH_Component component)
            {
                result.Inputs = component.Params.Input
                    .Select((p, i) => DescribePort(p, i, output: false)).ToArray();
                result.Outputs = component.Params.Output
                    .Select((p, i) => DescribePort(p, i, output: true)).ToArray();
            }
            else if (item is IGH_Param single)
            {
                result.Outputs = new[] { DescribePort(single, 0, output: true) };
            }
            return result;
        }

        static PortInfo DescribePort(IGH_Param parameter, int index, bool output) => new PortInfo
        {
            Index = index,
            Name = parameter.Name ?? "",
            NickName = parameter.NickName ?? "",
            TypeName = parameter.TypeName ?? "",
            DataCount = parameter.VolatileDataCount,
            Connections = (output ? parameter.Recipients : parameter.Sources)
                .Select(other => new ComponentPortRef
                {
                    ComponentId = other.Attributes?.GetTopLevel?.DocObject?.InstanceGuid ?? other.InstanceGuid,
                    PortIndex = IndexOf(other, output),
                })
                .ToArray(),
        };

        /// <summary>对端在其宿主组件里的端口序号。取不到就给 0(参数对象只有一个端口)。</summary>
        static int IndexOf(IGH_Param parameter, bool output)
        {
            if (parameter.Attributes?.GetTopLevel?.DocObject is IGH_Component owner)
            {
                List<IGH_Param> ports = output ? owner.Params.Input : owner.Params.Output;
                int index = ports.IndexOf(parameter);
                if (index >= 0) return index;
            }
            return 0;
        }
    }
}
