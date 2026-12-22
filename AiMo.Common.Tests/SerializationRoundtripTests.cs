// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using CsCheck;
using Xunit;
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;

namespace AiMo.Common.Tests
{
    /// <summary>v2 DTO JSON 往返保真:任一字段被静默丢弃/篡改都会使二次序列化不一致而证伪。</summary>
    public class SerializationRoundtripTests
    {
        static void AssertRoundtrips<T>(T value)
        {
            string json1 = ControlJson.Serialize(value);
            T? back = ControlJson.Deserialize<T>(json1);
            Assert.NotNull(back);
            string json2 = ControlJson.Serialize(back);
            Assert.Equal(json1, json2);
        }

        [Fact]
        public void SkillRunRequest_Roundtrips() =>
            Generators.SkillRunRequests.Sample(AssertRoundtrips, iter: 500);

        [Fact]
        public void ExecutionRequest_Roundtrips() =>
            Generators.ExecutionRequests.Sample(AssertRoundtrips, iter: 500);

        [Fact]
        public void ExecutionReport_Roundtrips() =>
            Generators.ExecutionReports.Sample(AssertRoundtrips, iter: 500);

        [Fact]
        public void TargetInfo_Roundtrips() =>
            Generators.TargetInfos.Sample(AssertRoundtrips, iter: 300);

        [Fact]
        public void TargetSelector_Roundtrips() =>
            Generators.Selectors.Sample(AssertRoundtrips, iter: 300);

        [Fact]
        public void SkillRunRequest_PreservesKeyFieldsExactly() =>
            Generators.SkillRunRequests.Sample(req =>
            {
                SkillRunRequest back = ControlJson.Deserialize<SkillRunRequest>(ControlJson.Serialize(req))!;
                Assert.Equal(req.RunId, back.RunId);
                Assert.Equal(req.DeadlineUtc, back.DeadlineUtc);
                Assert.Equal(req.Kind, back.Kind);
                Assert.Equal(req.GroundingMode, back.GroundingMode);
                Assert.Equal(req.ExpectedGeneration, back.ExpectedGeneration);
                Assert.Equal(req.AgentId, back.AgentId);
                Assert.Equal(req.ConversationId, back.ConversationId);
                Assert.Equal(req.Target.RhinoDocumentId, back.Target.RhinoDocumentId);
                Assert.Equal(req.Target.InstanceId, back.Target.InstanceId);
                Assert.Equal(req.Target.DocumentId, back.Target.DocumentId);
            }, iter: 500);
    }
}
