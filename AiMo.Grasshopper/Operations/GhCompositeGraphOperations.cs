// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Grasshopper.Kernel;
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>
    /// 复合图操作(4 条):一次调用建/改/读/清一整张子图。
    ///
    /// 存在的理由是**往返次数**:一张十来个组件的图,逐条调用要几十个往返,而中途任何一次失败
    /// 都会留下半张图。这里整批校验、整批施加,由咽喉点统一回滚。
    /// </summary>
    sealed class GhCompositeGraphOperations : OperationGroup<GhOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.GhDocument;

        // —— 参数 / 结果 ——

        public sealed class GraphNode
        {
            /// <summary>本次请求内的局部键,供 <see cref="GraphLink"/> 引用。必须唯一。</summary>
            public string Key { get; set; } = "";

            /// <summary>Component type; or name it with <see cref="Name"/> (as gh_add_component).</summary>
            public Guid? ComponentGuid { get; set; }
            public string Name { get; set; } = "";
            public string NickName { get; set; } = "";

            /// <summary>Canvas pivot. Omitted = 0 (host-integration 9.1, create rule).</summary>
            public double? PivotX { get; set; }

            /// <summary>Canvas pivot. Omitted = 0.</summary>
            public double? PivotY { get; set; }
        }

        public sealed class GraphLink
        {
            public string FromKey { get; set; } = "";
            public int FromPort { get; set; }
            public string ToKey { get; set; } = "";
            public int ToPort { get; set; }
        }

        public sealed class BuildGraphParameters
        {
            public GraphNode[] Nodes { get; set; } = Array.Empty<GraphNode>();
            public GraphLink[] Links { get; set; } = Array.Empty<GraphLink>();
        }

        public sealed class GraphIdentity
        {
            /// <summary>插件铸造的 GUID。作用域 = 一个 DocumentId + 一个世代(design §17)。</summary>
            public Guid GraphId { get; set; }
            public Guid DocumentId { get; set; }
            public long Generation { get; set; }
        }

        public sealed class BuildGraphResult
        {
            public GraphIdentity Graph { get; set; } = new GraphIdentity();

            /// <summary>局部键 → 实例 id。调用方后续引用这些组件用得上。</summary>
            public string[] Keys { get; set; } = Array.Empty<string>();
            public Guid[] InstanceIds { get; set; } = Array.Empty<Guid>();
            public int LinkCount { get; set; }
        }

        public sealed class GraphIdParameters
        {
            public Guid GraphId { get; set; }
        }

        public sealed class MutateGraphParameters
        {
            public Guid GraphId { get; set; }
            public GraphNode[] AddNodes { get; set; } = Array.Empty<GraphNode>();
            public GraphLink[] AddLinks { get; set; } = Array.Empty<GraphLink>();
            public Guid[] RemoveInstanceIds { get; set; } = Array.Empty<Guid>();
        }

        public sealed class GraphContentResult
        {
            public GraphIdentity Graph { get; set; } = new GraphIdentity();
            public GhComponentGraphOperations.ComponentInfoResult[] Components { get; set; } =
                Array.Empty<GhComponentGraphOperations.ComponentInfoResult>();
            public int Count { get; set; }
        }

        public sealed class ClearGraphResult
        {
            public int RemovedCount { get; set; }
        }

        // —— 注册 ——

        protected override void Register()
        {
            Add<BuildGraphParameters, BuildGraphResult>(
                "gh_build_graph", "1.1.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    Dictionary<string, Guid> placed = Place(context, parameters.Nodes);
                    int links = Connect(context, placed, parameters.Links);

                    GraphIdentity identity = GhGraphRegistry.Mint(context.Document.DocumentID, placed.Values);
                    GhDocumentActivation.EnableThenNewSolution(context.Document);
                    return new BuildGraphResult
                    {
                        Graph = identity,
                        Keys = placed.Keys.ToArray(),
                        InstanceIds = placed.Values.ToArray(),
                        LinkCount = links,
                    };
                });

            Add<MutateGraphParameters, BuildGraphResult>(
                "gh_mutate_graph", "1.1.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    GraphIdentity identity = GhGraphRegistry.Require(parameters.GraphId, context.Document.DocumentID);

                    IGH_DocumentObject[] removing = parameters.RemoveInstanceIds
                        .Select(context.Require).ToArray();
                    Dictionary<string, Guid> placed = Place(context, parameters.AddNodes);
                    int links = Connect(context, placed, parameters.AddLinks);

                    if (removing.Length > 0)
                    {
                        context.Document.RemoveObjects(removing, update: false);
                    }
                    GhGraphRegistry.Update(parameters.GraphId, placed.Values, parameters.RemoveInstanceIds);
                    GhDocumentActivation.EnableThenNewSolution(context.Document);
                    return new BuildGraphResult
                    {
                        Graph = identity,
                        Keys = placed.Keys.ToArray(),
                        InstanceIds = placed.Values.ToArray(),
                        LinkCount = links,
                    };
                });

            Add<GraphIdParameters, GraphContentResult>(
                "gh_get_graph", "1.0.0", OperationMutability.ReadOnly,
                (context, parameters) =>
                {
                    GraphIdentity identity = GhGraphRegistry.Require(parameters.GraphId, context.Document.DocumentID);
                    GhComponentGraphOperations.ComponentInfoResult[] components =
                        GhGraphRegistry.Members(parameters.GraphId)
                            .Select(id => context.Document.FindObject(id, topLevelOnly: false))
                            .Where(x => x != null)
                            .Select(GhComponentGraphOperations.Describe)
                            .ToArray();
                    return new GraphContentResult
                    {
                        Graph = identity,
                        Components = components,
                        Count = components.Length,
                    };
                });

            Add<GraphIdParameters, ClearGraphResult>(
                "gh_clear_graph", "1.0.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    GhGraphRegistry.Require(parameters.GraphId, context.Document.DocumentID);
                    IGH_DocumentObject[] members = GhGraphRegistry.Members(parameters.GraphId)
                        .Select(id => context.Document.FindObject(id, topLevelOnly: false))
                        .Where(x => x != null)
                        .ToArray();

                    context.Document.RemoveObjects(members, update: false);
                    GhGraphRegistry.Forget(parameters.GraphId);
                    GhDocumentActivation.EnableThenNewSolution(context.Document);
                    return new ClearGraphResult { RemovedCount = members.Length };
                });
        }

        // —— 实现 ——

        /// <summary>先整批校验(键唯一、类型可解析)再逐个放置 —— 中途失败由咽喉点统一回滚。</summary>
        static Dictionary<string, Guid> Place(GhOperationContext context, GraphNode[] nodes)
        {
            var placed = new Dictionary<string, Guid>(StringComparer.Ordinal);
            if (nodes == null || nodes.Length == 0)
            {
                return placed;
            }
            if (nodes.Length > CommonOperationDtos.BatchItemCap)
            {
                throw new ArgumentException(
                    $"'nodes' has {nodes.Length} items, over the {CommonOperationDtos.BatchItemCap} cap.");
            }

            foreach (GraphNode node in nodes)
            {
                if (string.IsNullOrWhiteSpace(node.Key))
                {
                    throw new ArgumentException("Every node needs a non-empty 'key'.");
                }
                if (placed.ContainsKey(node.Key))
                {
                    throw new ArgumentException($"Duplicate node key '{node.Key}'.");
                }
                placed[node.Key] = Guid.Empty;
            }

            foreach (GraphNode node in nodes)
            {
                context.ThrowIfCancelled();
                IGH_DocumentObject added = GhComponentGraphOperations.Add(
                    context,
                    new GhComponentGraphOperations.AddComponentParameters
                    {
                        ComponentGuid = node.ComponentGuid,
                        Name = node.Name,
                        NickName = node.NickName,
                        PivotX = node.PivotX,
                        PivotY = node.PivotY,
                    });
                placed[node.Key] = added.InstanceGuid;
            }
            return placed;
        }

        static int Connect(GhOperationContext context, Dictionary<string, Guid> placed, GraphLink[] links)
        {
            if (links == null || links.Length == 0)
            {
                return 0;
            }
            GraphEdge[] edges = links.Select(link => new GraphEdge
            {
                From = new ComponentPortRef { ComponentId = Resolve(placed, link.FromKey), PortIndex = link.FromPort },
                To = new ComponentPortRef { ComponentId = Resolve(placed, link.ToKey), PortIndex = link.ToPort },
            }).ToArray();

            return GhComponentGraphOperations.Wire(context, edges, connect: true).EdgeCount;
        }

        /// <summary>局部键或既有实例 id 都可以 —— 但**必须**是其中之一,不猜。</summary>
        static Guid Resolve(Dictionary<string, Guid> placed, string key)
        {
            if (placed.TryGetValue(key ?? "", out Guid instanceId)) return instanceId;
            if (Guid.TryParse(key, out Guid parsed)) return parsed;
            throw new ArgumentException($"Link references unknown node key '{key}'.");
        }
    }
}
