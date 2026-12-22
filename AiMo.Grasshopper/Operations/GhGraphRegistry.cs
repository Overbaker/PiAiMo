// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>
    /// <c>graph_id</c> 身份(design §17)。id 由**插件铸造**,作用域 = 一个 GH DocumentId + 一个世代。
    ///
    /// 跨文档、陈旧世代、未知 id 一律失败,**绝不重绑** —— 重绑意味着调用方以为在改 A 图,
    /// 实际改的是 B 图,而两者都在同一块画布上,看起来毫无异常。
    /// 只活在进程内存里:图身份不随 .gh 存档走,重开 Rhino 后旧 id 必然解析失败(fail-closed)。
    /// </summary>
    static class GhGraphRegistry
    {
        sealed class Entry
        {
            public Guid DocumentId;
            public long Generation;
            public readonly HashSet<Guid> Members = new HashSet<Guid>();
        }

        static readonly object Gate = new object();
        static readonly Dictionary<Guid, Entry> Graphs = new Dictionary<Guid, Entry>();

        public static GhCompositeGraphOperations.GraphIdentity Mint(Guid documentId, IEnumerable<Guid> members)
        {
            var id = Guid.NewGuid();
            long generation = GhTargetGenerations.Current(documentId);
            lock (Gate)
            {
                var entry = new Entry { DocumentId = documentId, Generation = generation };
                foreach (Guid member in members) entry.Members.Add(member);
                Graphs[id] = entry;
            }
            return new GhCompositeGraphOperations.GraphIdentity
            {
                GraphId = id,
                DocumentId = documentId,
                Generation = generation,
            };
        }

        /// <summary>解析并复验作用域。任何一条不符即抛,由咽喉点统一转成失败报告。</summary>
        public static GhCompositeGraphOperations.GraphIdentity Require(Guid graphId, Guid documentId)
        {
            lock (Gate)
            {
                if (!Graphs.TryGetValue(graphId, out Entry entry))
                {
                    throw new ArgumentException($"Unknown graph id {graphId}.");
                }
                if (entry.DocumentId != documentId)
                {
                    throw new ArgumentException(
                        $"Graph {graphId} belongs to document {entry.DocumentId}, not {documentId}.");
                }
                return new GhCompositeGraphOperations.GraphIdentity
                {
                    GraphId = graphId,
                    DocumentId = entry.DocumentId,
                    Generation = entry.Generation,
                };
            }
        }

        public static Guid[] Members(Guid graphId)
        {
            lock (Gate)
            {
                return Graphs.TryGetValue(graphId, out Entry entry)
                    ? entry.Members.ToArray()
                    : Array.Empty<Guid>();
            }
        }

        public static void Update(Guid graphId, IEnumerable<Guid> added, IEnumerable<Guid> removed)
        {
            lock (Gate)
            {
                if (!Graphs.TryGetValue(graphId, out Entry entry)) return;
                foreach (Guid member in added) entry.Members.Add(member);
                foreach (Guid member in removed) entry.Members.Remove(member);
                // 图变了就推进它自己的世代:拿着旧世代的调用方据此知道自己的快照已过期。
                entry.Generation = GhTargetGenerations.Current(entry.DocumentId) + 1;
            }
        }

        public static void Forget(Guid graphId)
        {
            lock (Gate)
            {
                Graphs.Remove(graphId);
            }
        }
    }
}
