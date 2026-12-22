// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using Newtonsoft.Json.Linq;
using Xunit;

namespace AiMo.Common.Tests
{
    public class ControlPipeProtocolTests
    {
        [Fact]
        public void SessionResponse_RoundtripsRequiredControlSessionId()
        {
            var target = new SkillRunTargetInfo { DocumentId = Guid.NewGuid() };
            string response = ControlPipeProtocol.BuildSessionResponse("session-pipe", target, "session-123");

            Assert.Equal("session-123", (string?)JObject.Parse(response)["ControlSessionId"]);
            Assert.True(ControlPipeProtocol.TryParseSessionResponse(
                response, out string pipeName, out SkillRunTargetInfo? parsedTarget,
                out string controlSessionId));
            Assert.Equal("session-pipe", pipeName);
            Assert.Equal("session-123", controlSessionId);
            Assert.Equal(target.DocumentId, parsedTarget?.DocumentId);
        }

        [Theory]
        [InlineData(null)]
        [InlineData("")]
        public void SessionResponse_WithoutControlSessionId_IsRejected(string? controlSessionId)
        {
            var frame = new JObject
            {
                ["V"] = ControlPipeProtocol.Version,
                ["Kind"] = ControlPipeProtocol.StatusKind,
                ["Code"] = ControlPipeProtocol.StatusReady,
                ["SessionPipeName"] = "session-pipe",
            };
            if (controlSessionId != null)
            {
                frame["ControlSessionId"] = controlSessionId;
            }

            Assert.False(ControlPipeProtocol.TryParseSessionResponse(
                frame.ToString(), out _, out _, out _));
        }

        [Fact]
        public void SessionResponseBuilder_RefusesEmptyControlSessionId()
        {
            Assert.Throws<ArgumentException>(() =>
                ControlPipeProtocol.BuildSessionResponse("session-pipe", null, ""));
        }
    }
}
