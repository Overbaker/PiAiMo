// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using CsCheck;
using AiMo.Common.Session;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 块F 的存储面,键 = <see cref="ControlSessionId"/>(task 4.14–4.16)。
    ///
    /// 存储改成进程内之后**整个类型都在 net8.0 上**,不再需要注入 seam 才能脱离 Rhino 验证 ——
    /// 这里跑的就是宿主实际用的那一份实现,不是它的替身。
    /// </summary>
    public class SessionBindingStoreTests
    {
        static readonly Guid Host = Guid.NewGuid();

        static TargetRef Target(string path = "") => new TargetRef
        {
            RhinoDocumentId = Guid.NewGuid(),
            DocumentPath = path,
            DocumentName = "doc",
        };

        static SessionBinding Bind(
            SessionBindingStore store, ControlSessionId session, string agent = "agent-1",
            string conversation = "conv-1", TargetScope scope = TargetScope.RhinoDocument, TargetRef target = null) =>
            store.Upsert(session, agent, conversation, Host, scope, target ?? Target());

        [Fact]
        public void First_write_stores_the_binding_under_its_control_session_id()
        {
            var store = new SessionBindingStore();
            var session = ControlSessionId.New();

            SessionBinding binding = Bind(store, session);

            Assert.Equal(session, binding.ControlSessionId);
            Assert.Equal(Host, binding.HostInstanceId);
            Assert.Equal(1, binding.Version);
            Assert.Equal(SessionBindingLookup.Found, store.ResolveBySession(session, "agent-1", out _));
        }

        [Fact]
        public void Rewriting_the_same_session_bumps_the_version_in_place()
        {
            var store = new SessionBindingStore();
            var session = ControlSessionId.New();

            Bind(store, session, conversation: "conv-1");
            SessionBinding second = Bind(store, session, conversation: "conv-2");

            Assert.Equal(2, second.Version);
            Assert.Equal("conv-2", second.ConversationId);
            Assert.Single(store.All());
        }

        /// <summary>
        /// 旧键 <c>(DocumentKey, AgentId)</c> 让同一 agent 的两个对话在同一文档上**互相覆盖绑定**,
        /// 并复用同一个 <see cref="ControlSessionId"/>。改键后两条绑定各自独立。
        /// </summary>
        [Fact]
        public void Two_conversations_of_one_agent_on_one_document_no_longer_overwrite_each_other()
        {
            var store = new SessionBindingStore();
            var first = ControlSessionId.New();
            var second = ControlSessionId.New();

            Bind(store, first, conversation: "conv-1", target: Target(@"C:\a.3dm"));
            Bind(store, second, conversation: "conv-2", target: Target(@"C:\a.3dm"));

            Assert.Equal(2, store.All().Count);
            Assert.Equal(SessionBindingLookup.Found, store.ResolveBySession(first, "agent-1", out SessionBinding one));
            Assert.Equal(SessionBindingLookup.Found, store.ResolveBySession(second, "agent-1", out SessionBinding two));
            Assert.Equal("conv-1", one.ConversationId);
            Assert.Equal("conv-2", two.ConversationId);
            Assert.NotEqual(one.ControlSessionId, two.ControlSessionId);
        }

        /// <summary>task 4.15:未保存的文档没有磁盘路径,但它现在**可以**取得绑定与 handle。</summary>
        [Fact]
        public void An_unsaved_document_can_be_bound()
        {
            var store = new SessionBindingStore();
            var session = ControlSessionId.New();

            SessionBinding binding = Bind(store, session, target: Target(path: ""));

            Assert.Equal("", binding.LastTarget.DocumentPath);
            Assert.NotEqual(Guid.Empty, binding.LastTarget.RhinoDocumentId);
            Assert.Equal(SessionBindingLookup.Found, store.ResolveBySession(session, "agent-1", out _));
        }

        [Fact]
        public void A_binding_without_a_control_session_id_is_refused()
        {
            var store = new SessionBindingStore();

            // 会话 id 就是键。没有它就无处存放,也无从 resume —— 不编一个。
            Assert.Throws<ArgumentException>(() => Bind(store, default));
        }

        [Fact]
        public void The_scope_survives_so_resume_can_rebuild_the_same_level()
        {
            var store = new SessionBindingStore();
            var session = ControlSessionId.New();

            Bind(store, session, scope: TargetScope.GhDocument);

            Assert.Equal(SessionBindingLookup.Found, store.ResolveBySession(session, "agent-1", out SessionBinding resumed));
            Assert.Equal(TargetScope.GhDocument, resumed.Scope);
        }

        [Fact]
        public void A_handle_session_prefix_resolves_to_the_unique_full_session_id()
        {
            var store = new SessionBindingStore();
            var full = new ControlSessionId("1234abcd111111111111111111111111");
            Bind(store, full);

            Assert.Equal(SessionBindingLookup.Found, store.ResolveBySession(
                new ControlSessionId("1234abcd"), "agent-1", out SessionBinding resumed));
            Assert.Equal(full, resumed.ControlSessionId);
        }

        [Fact]
        public void A_colliding_handle_session_prefix_is_rejected_instead_of_choosing_a_binding()
        {
            var store = new SessionBindingStore();
            Bind(store, new ControlSessionId("1234abcd111111111111111111111111"));
            Bind(store, new ControlSessionId("1234abcd222222222222222222222222"), conversation: "conv-2");

            Assert.Equal(SessionBindingLookup.AmbiguousPrefix,
                store.ResolveBySession(new ControlSessionId("1234abcd"), "agent-1", out _));
        }

        [Fact]
        public void Resume_is_scoped_to_the_owning_agent()
        {
            var store = new SessionBindingStore();
            var session = ControlSessionId.New();
            Bind(store, session);

            Assert.Equal(SessionBindingLookup.NotFound, store.ResolveBySession(session, "agent-2", out _));
        }

        [Fact]
        public void Store_evicts_oldest_bindings_beyond_the_cap()
        {
            var clock = new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
            var store = new SessionBindingStore(cap: 3, clock: () => clock);
            var sessions = Enumerable.Range(0, 10).Select(_ => ControlSessionId.New()).ToList();

            foreach (ControlSessionId session in sessions)
            {
                clock = clock.AddMinutes(1);
                Bind(store, session);
            }

            Assert.Equal(3, store.All().Count);
            Assert.Equal(SessionBindingLookup.Found, store.ResolveBySession(sessions[9], "agent-1", out _));
            Assert.Equal(SessionBindingLookup.NotFound, store.ResolveBySession(sessions[0], "agent-1", out _));
        }

        /// <summary>
        /// 落盘那版每次读都反序列化出一个**新**对象。改成进程内字典后若直接交出存储实例,
        /// 调用方一次无心的赋值就会静默改写绑定,而那种改写既没有版本号也没有时间戳。
        /// </summary>
        [Fact]
        public void Reads_hand_back_snapshots_not_the_stored_instance()
        {
            var store = new SessionBindingStore();
            var session = ControlSessionId.New();
            Bind(store, session, conversation: "conv-1");

            Assert.Equal(SessionBindingLookup.Found, store.ResolveBySession(session, "agent-1", out SessionBinding first));
            first.ConversationId = "tampered";
            first.LastTarget.DocumentName = "tampered";

            Assert.Equal(SessionBindingLookup.Found, store.ResolveBySession(session, "agent-1", out SessionBinding second));
            Assert.Equal("conv-1", second.ConversationId);
            Assert.Equal("doc", second.LastTarget.DocumentName);
        }

        /// <summary>
        /// PBT **P7 进程绑定**(task 4.19):宿主重启并重开同一文件后，旧 handle 必失效。
        ///
        /// 绑定改成进程内之后，"宿主重启"在存储层就是**换一个 store 实例** ——
        /// 重开同一个文件、连运行期身份都原样重放，也一条都恢复不出来。
        /// 这正是 4.16 那条"不落盘"要买到的性质：失效是结构性的，不依赖任何过期判定。
        /// </summary>
        [Fact]
        public void P7_A_restarted_host_resumes_nothing_even_if_the_same_documents_reopen() =>
            Gen.Select(Gen.Guid, Gen.Guid, Gen.Const(0))
                .Sample(t =>
                {
                    (Guid documentId, Guid hostInstance, _) = t;
                    var session = ControlSessionId.New();
                    var target = new TargetRef { RhinoDocumentId = documentId, DocumentName = "doc" };

                    var beforeRestart = new SessionBindingStore();
                    beforeRestart.Upsert(session, "agent-1", "conv-1", hostInstance, TargetScope.RhinoDocument, target);
                    Assert.Equal(
                        SessionBindingLookup.Found,
                        beforeRestart.ResolveBySession(session, "agent-1", out _));

                    // 重启 = 新进程 = 新 store。文件重开、运行期身份照旧，也没有任何绑定跟过来。
                    var afterRestart = new SessionBindingStore();
                    Assert.Empty(afterRestart.All());
                    Assert.Equal(
                        SessionBindingLookup.NotFound,
                        afterRestart.ResolveBySession(session, "agent-1", out _));
                    Assert.Equal(
                        SessionBindingLookup.NotFound,
                        afterRestart.ResolveBySession(
                            new ControlSessionId(session.Value.Substring(0, 8)), "agent-1", out _));
                }, iter: 200);

        /// <summary>
        /// 会话前缀是截断的，而**唯一性只在当前存活的绑定之间成立** —— 不是与历史 handle 的对应关系。
        /// 调用方那条绑定被 LRU 淘汰后，另一条同前缀的绑定会被当作命中，
        /// 于是 resume 落在别人的目标上。存储层挡不住它（它手里没有 handle），
        /// 这也正是 Router 侧那道 `TargetChanged` 复核存在的理由（4.20）。
        /// </summary>
        [Fact]
        public void An_evicted_binding_can_be_shadowed_by_another_with_the_same_prefix()
        {
            var clock = new DateTimeOffset(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);
            var store = new SessionBindingStore(cap: 1, clock: () => clock);
            var caller = new ControlSessionId("1234abcd111111111111111111111111");
            var stranger = new ControlSessionId("1234abcd222222222222222222222222");

            Bind(store, caller, target: Target(@"C:\caller.3dm"));
            clock = clock.AddMinutes(1);
            Bind(store, stranger, target: Target(@"C:\stranger.3dm"));

            // 调用方拿着 8hex 前缀回来 —— 它自己那条已经被淘汰，剩下的那条却"唯一命中"。
            Assert.Equal(
                SessionBindingLookup.Found,
                store.ResolveBySession(new ControlSessionId("1234abcd"), "agent-1", out SessionBinding resumed));
            Assert.Equal(stranger, resumed.ControlSessionId);
            Assert.Equal(@"C:\stranger.3dm", resumed.LastTarget.DocumentPath);
        }

        [Fact]
        public void Stored_bindings_carry_no_transcript_field()
        {
            var store = new SessionBindingStore();
            SessionBinding binding = Bind(store, ControlSessionId.New());

            string json = ControlJson.Serialize(binding);

            Assert.DoesNotContain("transcript", json, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("message", json, StringComparison.OrdinalIgnoreCase);
        }
    }
}
