// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using CsCheck;
using Xunit;
using AiMo.Common.Execution;
using AiMo.Common.Transport;

namespace AiMo.Common.Tests
{
    /// <summary>混合模型扩展位(含枚举与可空 Payload/Effects/Grounding)往返保真。</summary>
    public class ExtensionFieldRoundtripTests
    {
        [Fact]
        public void ReportExtensionFields_RoundtripIncludingNullsAndEnums() =>
            Generators.ExecutionReports.Sample(report =>
            {
                ExecutionReport back = ControlJson.Deserialize<ExecutionReport>(ControlJson.Serialize(report))!;

                Assert.Equal(report.ConversationId, back.ConversationId);
                Assert.Equal(report.Status, back.Status);
                Assert.Equal(report.CompilationPhase, back.CompilationPhase);

                // 可空预留字段的 null 与非 null 都必须保真
                Assert.Equal(report.Effects is null, back.Effects is null);
                Assert.Equal(report.UndoInfo is null, back.UndoInfo is null);
                Assert.Equal(report.Grounding is null, back.Grounding is null);

                // Payload 的 null 必须**真的**是 C# null —— 用 JToken 时 JSON null 会变成 JValue(Null),
                // 那会让调用方的 `Payload == null` 静默失效。收窄成 JObject 后这条固化下来。
                Assert.Equal(report.Payload is null, back.Payload is null);
            }, iter: 500);

        [Fact]
        public void RequestExtensionSlots_Roundtrip() =>
            Generators.SkillRunRequests.Sample(req =>
            {
                SkillRunRequest back = ControlJson.Deserialize<SkillRunRequest>(ControlJson.Serialize(req))!;
                Assert.Equal(req.SchemaVersion, back.SchemaVersion);
                Assert.Equal(req.Kind, back.Kind);
                Assert.Equal(req.GroundingMode, back.GroundingMode);
                Assert.Equal(req.UndoPolicy, back.UndoPolicy);
                Assert.Equal(req.TargetRef, back.TargetRef);
            }, iter: 500);

        [Fact]
        public void EnumsSerializeAsStableStrings()
        {
            var report = new ExecutionReport { Status = ExecutionStatus.TimedOut, CompilationPhase = CompilationPhase.Failed };
            string json = ControlJson.Serialize(report);
            Assert.Contains("\"TimedOut\"", json);
            Assert.Contains("\"Failed\"", json);

            var request = new SkillRunRequest { Kind = ExecutionKind.GhCode, GroundingMode = GroundingMode.Summary };
            string reqJson = ControlJson.Serialize(request);
            Assert.Contains("\"GhCode\"", reqJson);
            Assert.Contains("\"Summary\"", reqJson);
        }
    }
}
