// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Router;
using AiMo.Router;

namespace AiMo.Router.Tests
{
    public class RouterProcessLifetimeTests
    {
        static TaskCompletionSource Signal() => new(TaskCreationOptions.RunContinuationsAsynchronously);

        [Fact]
        public async Task ADeadOwnerWinsOverSimultaneousReadiness()
        {
            int ready = 0;
            var reason = await RouterProcessLifetime.WaitAsync(Task.CompletedTask, Signal().Task,
                Task.CompletedTask, CancellationToken.None, () => ready++, TimeSpan.FromSeconds(1));
            Assert.Equal(RouterProcessStopReason.OwnerExited, reason);
            Assert.Equal(0, ready);
        }

        [Fact]
        public async Task ListenerFailureAfterReadinessEndsTheLifetime()
        {
            var failure = Signal();
            int ready = 0;
            var lifetime = RouterProcessLifetime.WaitAsync(Task.CompletedTask, failure.Task,
                Signal().Task, CancellationToken.None, () => ready++, TimeSpan.FromSeconds(1));
            Assert.Equal(1, ready);
            failure.SetResult();
            Assert.Equal(RouterProcessStopReason.ListenerFailed, await lifetime.WaitAsync(TimeSpan.FromSeconds(2)));
        }

        [Fact]
        public async Task StartupTimeoutNeverReportsReady()
        {
            int ready = 0;
            var reason = await RouterProcessLifetime.WaitAsync(Signal().Task, Signal().Task,
                Signal().Task, CancellationToken.None, () => ready++, TimeSpan.Zero);
            Assert.Equal(RouterProcessStopReason.StartupTimedOut, reason);
            Assert.Equal(0, ready);
        }

        [Fact]
        public async Task FaultedReadinessAndUnavailableOwnerFailWithoutReadiness()
        {
            Action neverReady = () => throw new InvalidOperationException("Must not report ready");
            Assert.Equal(RouterProcessStopReason.StartupFailed, await RouterProcessLifetime.WaitAsync(
                Task.FromException(new IOException()), Signal().Task, Signal().Task,
                CancellationToken.None, neverReady, TimeSpan.FromSeconds(1)));
            Assert.Equal(RouterProcessStopReason.OwnerUnavailable, await RouterProcessLifetime.WaitAsync(
                Task.CompletedTask, Signal().Task, Task.FromException(new UnauthorizedAccessException()),
                CancellationToken.None, neverReady, TimeSpan.FromSeconds(1)));
        }

        [Fact]
        public async Task StopRequestEndsTheReadyLifetime()
        {
            using var stop = new CancellationTokenSource();
            int ready = 0;
            var lifetime = RouterProcessLifetime.WaitAsync(Task.CompletedTask, Signal().Task,
                Signal().Task, stop.Token, () => ready++, TimeSpan.FromSeconds(1));
            stop.Cancel();
            Assert.Equal(RouterProcessStopReason.StopRequested, await lifetime.WaitAsync(TimeSpan.FromSeconds(2)));
            Assert.Equal(1, ready);
        }

        [Theory]
        [InlineData("ready", null)]
        [InlineData("existing", null)]
        [InlineData("failed", "listener_failed")]
        public void StartupRecordsAreVersionedAndBoundToTheActualChild(string state, string? failure)
        {
            var expected = new RouterStartupRecord(state, 123, 456, "AiMo.Router.test", failure);
            Assert.True(RouterStartupProtocol.TryParse(RouterStartupProtocol.Serialize(expected), out var record));
            Assert.Equal(expected, record);
            Assert.True(RouterStartupProtocol.Matches(record, 123, 456, "AiMo.Router.test"));
            Assert.False(RouterStartupProtocol.Matches(record, 124, 456, "AiMo.Router.test"));
            Assert.False(RouterStartupProtocol.Matches(record, 123, 457, "AiMo.Router.test"));
            Assert.False(RouterStartupProtocol.Matches(record, 123, 456, "AiMo.Router.other"));
        }

        [Theory]
        [InlineData("ready")]
        [InlineData("AiMo.Router.test")]
        [InlineData("{\"schema\":\"wrong\"}")]
        [InlineData("[]")]
        public void DiagnosticsAreNotStartupRecords(string text) => Assert.False(RouterStartupProtocol.TryParse(text, out _));

        [Fact]
        public void DuplicateOrExtraFieldsAndOversizedRecordsAreRejected()
        {
            string valid = RouterStartupProtocol.Serialize(new RouterStartupRecord("ready", 1, 2, "pipe"));
            Assert.False(RouterStartupProtocol.TryParse(valid.Replace("{", "{\"processId\":9,"), out _));
            Assert.False(RouterStartupProtocol.TryParse(valid.Replace("{", "{\"unexpected\":true,"), out _));
            Assert.False(RouterStartupProtocol.TryParse(new string(' ', RouterStartupProtocol.MaxCharacters + 1), out _));
        }
    }
}
