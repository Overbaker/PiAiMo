// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Xunit;
using AiMo.Common.Execution;
using AiMo.Common.Transport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// v2 边界严格性:枚举拒整数越界值、拒未知/旧字段(不双读)、非空 object Payload 往返保真。
    /// </summary>
    public class StrictDeserializationTests
    {
        [Theory]
        [InlineData("{\"Kind\":99}")]
        [InlineData("{\"Kind\":\"Bogus\"}")]
        [InlineData("{\"GroundingMode\":99}")]
        public void UndefinedEnumValues_AreRejected(string json)
        {
            Assert.ThrowsAny<JsonException>(() => ControlJson.Deserialize<SkillRunRequest>(json));
        }

        [Theory]
        [InlineData("{\"RequestId\":\"x\"}")]
        [InlineData("{\"AutoRun\":true}")]
        [InlineData("{\"ShowWindow\":true}")]
        [InlineData("{\"TargetMode\":\"Rhino\"}")]
        [InlineData("{\"Unknown\":1}")]
        public void UnknownOrLegacyMembers_AreRejected(string json)
        {
            Assert.ThrowsAny<JsonException>(() => ControlJson.Deserialize<SkillRunRequest>(json));
        }

        [Theory]
        // Payload 恒为 JSON **对象**:标量/数组不再是合法负载(operation 结果都是 typed DTO),
        // 收窄类型同时消掉了 JToken 遇 JSON null 变成 JValue(Null) 的陷阱。
        [InlineData("{}")]
        [InlineData("{\"a\":1,\"b\":[true,null,\"x\"]}")]
        [InlineData("{\"nested\":{\"deep\":[1,2,3]}}")]
        public void NonNullPayload_Roundtrips(string payloadJson)
        {
            var report = new ExecutionReport
            {
                RunId = Guid.NewGuid(),
                Status = ExecutionStatus.Succeeded,
                Payload = JObject.Parse(payloadJson),
            };

            string json1 = ControlJson.Serialize(report);
            ExecutionReport back = ControlJson.Deserialize<ExecutionReport>(json1)!;
            string json2 = ControlJson.Serialize(back);
            Assert.Equal(json1, json2);
        }

        [Fact]
        public void OperationSlots_Roundtrip()
        {
            var request = new SkillRunRequest
            {
                RunId = Guid.NewGuid(),
                Kind = ExecutionKind.Operation,
                OperationName = "create_sphere",
                OperationVersion = "1.0.0",
                Parameters = JObject.Parse("{\"radius\":5,\"center\":[0,0,0]}"),
            };
            string json1 = ControlJson.Serialize(request);
            SkillRunRequest back = ControlJson.Deserialize<SkillRunRequest>(json1)!;
            Assert.Equal("create_sphere", back.OperationName);
            Assert.Equal("1.0.0", back.OperationVersion);
            Assert.Equal(json1, ControlJson.Serialize(back)); // 含 Parameters 的往返保真
        }
    }
}
