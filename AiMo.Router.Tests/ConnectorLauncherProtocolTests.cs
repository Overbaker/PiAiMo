// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text.Json;
using AiMo.Common.Router;

namespace AiMo.Router.Tests
{
    public class ConnectorLauncherProtocolTests
    {
        static string State() => JsonSerializer.Serialize(new { schemaVersion = ConnectorLauncherProtocol.Schema,
            sequence = 1, processId = 20, ownerProcessId = 10, kind = "state", phase = "online", paired = true,
            cloudUrl = "https://cloud.test", deviceId = "device-one", activeExecutions = 2, errorCode = (string?)null });
        [Fact]
        public void StateRequiresTheActualChildOwnerAndMonotonicSequence()
        {
            Assert.True(ConnectorLauncherProtocol.TryParse(State(), 20, 10, 0, out var message));
            Assert.Equal(ConnectorLauncherPhase.Online, message.State!.Value.Phase);
            Assert.False(ConnectorLauncherProtocol.TryParse(State(), 21, 10, 0, out _));
            Assert.False(ConnectorLauncherProtocol.TryParse(State(), 20, 11, 0, out _));
            Assert.False(ConnectorLauncherProtocol.TryParse(State(), 20, 10, 1, out _));
        }
        [Fact]
        public void PrivateCredentialsAndDuplicateFieldsAreNotAccepted()
        {
            Assert.False(ConnectorLauncherProtocol.TryParse(State().Replace("{", "{\"deviceCredential\":\"secret\","), 20, 10, 0, out _));
            Assert.False(ConnectorLauncherProtocol.TryParse(State().Replace("{", "{\"sequence\":99,"), 20, 10, 0, out _));
            Assert.False(ConnectorLauncherProtocol.TryParse(State().Replace("https://cloud.test", "https://cloud.test/?token=secret"), 20, 10, 0, out _));
            Assert.False(ConnectorLauncherProtocol.TryParse(State().Replace("\"paired\":true", "\"paired\":false"), 20, 10, 0, out _));
        }
        [Fact]
        public void RepliesCorrelateWithTheIssuedCommandAndCannotCarryCredentials()
        {
            Guid id = Guid.NewGuid();
            using var command = JsonDocument.Parse(ConnectorLauncherProtocol.Command("shutdown", id));
            Assert.Equal(id.ToString("D"), command.RootElement.GetProperty("requestId").GetString());
            string reply = JsonSerializer.Serialize(new { schemaVersion = ConnectorLauncherProtocol.Schema, sequence = 2,
                processId = 20, ownerProcessId = 10, kind = "reply", requestId = id, ok = true, errorCode = (string?)null });
            Assert.True(ConnectorLauncherProtocol.TryParse(reply, 20, 10, 1, out var result));
            Assert.Equal(id, result.RequestId);
            Assert.Throws<ArgumentException>(() => ConnectorLauncherProtocol.Command("exec", id));
        }

        [Fact]
        public void PairCommandCarriesOnlyValidatedOneTimeFields()
        {
            Guid requestId = Guid.NewGuid(), pairingId = Guid.NewGuid();
            using var command = JsonDocument.Parse(ConnectorLauncherProtocol.PairCommand(requestId, pairingId.ToString("D"), new string('p', 43)));
            Assert.Equal(new[] { "action", "pairingCode", "pairingId", "requestId", "schemaVersion" },
                command.RootElement.EnumerateObject().Select(property => property.Name).OrderBy(name => name).ToArray());
            Assert.Equal("pair", command.RootElement.GetProperty("action").GetString());
            Assert.Throws<ArgumentException>(() => ConnectorLauncherProtocol.PairCommand(requestId, "bad", new string('p', 43)));
            Assert.Throws<ArgumentException>(() => ConnectorLauncherProtocol.PairCommand(requestId, pairingId.ToString("D"), "short"));
        }

        [Fact]
        public void ACleanFirstRunBeginsBrowserLoginExactlyOnce()
        {
            Assert.True(ConnectorFirstRunPolicy.ShouldBegin(ConnectorLauncherPhase.Unpaired, false, false, false));
            Assert.False(ConnectorFirstRunPolicy.ShouldBegin(ConnectorLauncherPhase.Unpaired, true, false, false));
            Assert.False(ConnectorFirstRunPolicy.ShouldBegin(ConnectorLauncherPhase.Unpaired, false, true, false));
            Assert.False(ConnectorFirstRunPolicy.ShouldBegin(ConnectorLauncherPhase.Unpaired, false, false, true));
            Assert.False(ConnectorFirstRunPolicy.ShouldBegin(ConnectorLauncherPhase.Paired, false, false, false));
            Assert.False(ConnectorFirstRunPolicy.ShouldBegin(ConnectorLauncherPhase.Failed, false, false, false));
        }
    }
}
