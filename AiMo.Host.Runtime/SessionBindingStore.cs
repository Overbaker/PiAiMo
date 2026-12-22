// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using AiMo.Common.Targeting;

namespace AiMo.Common.Session
{
    /// <summary>
    /// 一次绑定查找的结果。**枚举而不是 bool** —— 三种失败对调用方的含义并不相同,
    /// 而 handle 的失效码要按它们分档:压成一个 false 之后,宿主再也没法说清它到底是
    /// "从没有过这条绑定"、"被 LRU 淘汰了",还是"你给的 8hex 前缀同时命中了两条"。
    /// </summary>
    public enum SessionBindingLookup
    {
        Found = 0,

        /// <summary>没有这条绑定:从未存在、已被 LRU 淘汰、或属于另一个 agent。三者在存储侧不可分。</summary>
        NotFound = 1,

        /// <summary>
        /// handle 携带的 8hex 会话前缀同时命中多条绑定。**fail closed** ——
        /// 任选一条就是把调用方悄悄接到另一次会话上去。
        /// </summary>
        AmbiguousPrefix = 2,
    }

    /// <summary>
    /// 会话绑定存储:以 <see cref="ControlSessionId"/> 为键的**进程内** LRU(上限
    /// <see cref="SessionBindingEviction.DefaultCap"/>,按 <see cref="SessionBinding.UpdatedAt"/> 淘汰)。
    ///
    /// 只存"这个会话上次在哪个目标上工作",**不存 transcript**。
    /// 恢复时必须由调用方对 live target 重验证 —— 本存储不保证目标仍然存在,也**绝不**替调用方另选一个。
    ///
    /// <para><b>不落盘</b>(两个 <c>PersistentBindingSettings</c> 适配器与它们的 <c>IBindingSettings</c>
    /// seam 已一并删除):handle 是**进程绑定**的,宿主重启后所有绑定必然失效,
    /// 持久化到重启之后不产生任何可用能力。既然存储就在进程里,策略也不再需要注入 seam 才能脱离 Rhino
    /// 验证 —— 整个类型都在 net8.0 上,本机直接可测。</para>
    /// </summary>
    public sealed class SessionBindingStore
    {
        // 控制管道同时挂着多个监听线程,Upsert 是「读旧值 → 写新值 → 淘汰」的多步操作。
        readonly object gate = new object();
        readonly Dictionary<string, SessionBinding> bindings =
            new Dictionary<string, SessionBinding>(StringComparer.Ordinal);
        readonly int cap;
        readonly Func<DateTimeOffset> clock;

        public SessionBindingStore(int cap = SessionBindingEviction.DefaultCap, Func<DateTimeOffset>? clock = null)
        {
            this.cap = cap;
            this.clock = clock ?? (() => DateTimeOffset.UtcNow);
        }

        /// <summary>
        /// 写入/更新绑定并施加上限。会话 id 由调用方铸造后传入 —— 它属于一次控制会话,
        /// 存储层不能另铸一个,否则成功响应交给客户端的 id 将无法命中这里保存的绑定。
        ///
        /// **不再要求持久文档键**:绑定活在进程内,运行期身份就够用,未保存的文档因此也能绑定。
        /// </summary>
        public SessionBinding Upsert(
            ControlSessionId controlSessionId, string agentId, string conversationId,
            Guid hostInstanceId, TargetScope scope, TargetRef target)
        {
            if (controlSessionId.IsEmpty)
            {
                throw new ArgumentException(
                    "A session binding is keyed by its control session id.", nameof(controlSessionId));
            }

            lock (gate)
            {
                string key = controlSessionId.Value;
                bindings.TryGetValue(key, out SessionBinding? existing);
                var binding = new SessionBinding
                {
                    AgentId = agentId ?? "",
                    ConversationId = conversationId ?? "",
                    ControlSessionId = controlSessionId,
                    HostInstanceId = hostInstanceId,
                    Scope = scope,
                    LastTarget = target ?? new TargetRef(),
                    UpdatedAt = clock(),
                    Version = existing == null ? 1 : existing.Version + 1,
                };

                bindings[key] = binding;
                Evict();
                return Snapshot(binding);
            }
        }

        /// <summary>
        /// 按 <see cref="ControlSessionId"/> 找绑定(resume 只带会话 id 与 agent 身份,不带文档)。
        /// target handle 只携带规范 id 的 8 位前缀,因此短值按前缀解析且**必须唯一**;碰撞时
        /// 报 <see cref="SessionBindingLookup.AmbiguousPrefix"/>,绝不任选一条绑定。
        /// 完整 id 就是键本身,直接命中。
        /// </summary>
        public SessionBindingLookup ResolveBySession(
            ControlSessionId sessionId, string agentId, out SessionBinding binding)
        {
            string requested = sessionId.Value ?? "";
            string owner = agentId ?? "";
            binding = null!;

            lock (gate)
            {
                if (!ShortId.IsValid(requested))
                {
                    if (!bindings.TryGetValue(requested, out SessionBinding? exact) || !OwnedBy(exact, owner))
                    {
                        return SessionBindingLookup.NotFound;
                    }
                    binding = Snapshot(exact);
                    return SessionBindingLookup.Found;
                }

                SessionBinding? match = null;
                foreach (SessionBinding candidate in bindings.Values)
                {
                    if (!OwnedBy(candidate, owner)) continue;
                    if (!(candidate.ControlSessionId.Value ?? "").StartsWith(requested, StringComparison.Ordinal)) continue;
                    if (match != null) return SessionBindingLookup.AmbiguousPrefix;
                    match = candidate;
                }

                if (match == null) return SessionBindingLookup.NotFound;
                binding = Snapshot(match);
                return SessionBindingLookup.Found;
            }
        }

        public IReadOnlyList<SessionBinding> All()
        {
            lock (gate)
            {
                return bindings.Values.Select(Snapshot).ToList();
            }
        }

        static bool OwnedBy(SessionBinding binding, string agentId) =>
            string.Equals(binding.AgentId, agentId, StringComparison.Ordinal);

        void Evict()
        {
            if (bindings.Count <= cap)
            {
                return;
            }
            var living = new HashSet<string>(
                SessionBindingEviction.Evict(bindings.Values, cap).Select(b => b.ControlSessionId.Value ?? ""),
                StringComparer.Ordinal);
            foreach (string key in bindings.Keys.ToList())
            {
                if (!living.Contains(key))
                {
                    bindings.Remove(key);
                }
            }
        }

        /// <summary>
        /// 交出快照而不是存储实例。落盘那版每次读都反序列化出一个**新**对象;改成进程内字典后
        /// 直接交出实例,就等于把存储的内部状态摊给调用方 —— 一次无心的赋值会静默改写绑定,
        /// 而那种改写既没有版本号也没有时间戳,事后无从追查。
        /// </summary>
        static SessionBinding Snapshot(SessionBinding binding) => new SessionBinding
        {
            AgentId = binding.AgentId,
            ConversationId = binding.ConversationId,
            ControlSessionId = binding.ControlSessionId,
            HostInstanceId = binding.HostInstanceId,
            Scope = binding.Scope,
            LastTarget = new TargetRef
            {
                RhinoDocumentId = binding.LastTarget.RhinoDocumentId,
                DocumentId = binding.LastTarget.DocumentId,
                InstanceId = binding.LastTarget.InstanceId,
                DisplayTag = binding.LastTarget.DisplayTag,
                DocumentPath = binding.LastTarget.DocumentPath,
                DocumentName = binding.LastTarget.DocumentName,
            },
            UpdatedAt = binding.UpdatedAt,
            Version = binding.Version,
        };
    }
}
