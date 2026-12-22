// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using CsCheck;
using Xunit;
using AiMo.Common.Session;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;

namespace AiMo.Common.Tests
{
    /// <summary>会话/目标绑定契约:JSON 往返保真、无 transcript 字段、上限按 UpdatedAt 淘汰。</summary>
    public class SessionBindingTests
    {
        static readonly Gen<SessionBinding> Bindings =
            from agent in Generators.Text
            from conv in Generators.Text
            from session in Generators.Text
            from hostInstance in Gen.Guid
            from scope in Gen.OneOfConst(
                TargetScope.Host, TargetScope.RhinoDocument, TargetScope.GhDocument, TargetScope.GhComponent)
            from targetRhinoDoc in Gen.Guid
            from doc in Gen.Guid
            from instance in Gen.Guid
            from tag in Generators.Text
            from updated in Gen.DateTimeOffset
            from version in Gen.Int[0, 1000]
            select new SessionBinding
            {
                AgentId = agent,
                ConversationId = conv,
                ControlSessionId = new ControlSessionId(session),
                HostInstanceId = hostInstance,
                Scope = scope,
                LastTarget = new TargetRef
                {
                    RhinoDocumentId = targetRhinoDoc,
                    DocumentId = doc,
                    InstanceId = instance,
                    DisplayTag = tag,
                },
                UpdatedAt = updated,
                Version = version,
            };

        [Fact]
        public void SessionBinding_Roundtrips() =>
            Bindings.Sample(binding =>
            {
                string json1 = ControlJson.Serialize(binding);
                SessionBinding back = ControlJson.Deserialize<SessionBinding>(json1);
                string json2 = ControlJson.Serialize(back);
                Assert.Equal(json1, json2);
                Assert.Equal(binding.ControlSessionId, back.ControlSessionId);
                Assert.Equal(binding.HostInstanceId, back.HostInstanceId);
                Assert.Equal(binding.Scope, back.Scope);
                Assert.Equal(binding.LastTarget.DocumentId, back.LastTarget.DocumentId);
                Assert.Equal(binding.LastTarget.InstanceId, back.LastTarget.InstanceId);
            }, iter: 400);

        [Fact]
        public void SessionBinding_CarriesNoTranscriptField()
        {
            string[] names = typeof(SessionBinding).GetProperties()
                .Select(p => p.Name.ToLowerInvariant())
                .ToArray();
            Assert.All(names, n => Assert.False(n.Contains("transcript"), $"unexpected transcript-like field: {n}"));
        }

        [Fact]
        public void ControlSessionId_EncodesAsPlainString()
        {
            var binding = new SessionBinding { ControlSessionId = new ControlSessionId("sess-123") };
            string json = ControlJson.Serialize(binding);
            Assert.Contains("\"ControlSessionId\":\"sess-123\"", json);
        }

        [Fact]
        public void Eviction_KeepsNewestUpToCap_EvictsOldest()
        {
            Gen<(int count, int cap)> cases =
                from count in Gen.Int[0, 120]
                from cap in Gen.Int[0, 60]
                select (count, cap);

            cases.Sample(t =>
            {
                var bindings = Enumerable.Range(0, t.count)
                    .Select(i => new SessionBinding { UpdatedAt = DateTimeOffset.UnixEpoch.AddSeconds(i), Version = i })
                    .ToList();

                var retained = SessionBindingEviction.Evict(bindings, t.cap);

                Assert.Equal(Math.Min(t.count, t.cap), retained.Count);
                if (retained.Count > 0 && t.count > t.cap)
                {
                    DateTimeOffset minRetained = retained.Min(b => b.UpdatedAt);
                    var evicted = bindings.Where(b => !retained.Contains(b));
                    Assert.All(evicted, e => Assert.True(e.UpdatedAt <= minRetained));
                }
            }, iter: 300);
        }
    }
}
