// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Router;
using AiMo.Router;

namespace AiMo.Router.Tests
{
    public class RouterOwnerControlTests
    {
        sealed class OneCharacterReader(string text) : StringReader(text)
        {
            public override ValueTask<int> ReadAsync(Memory<char> buffer, CancellationToken cancellationToken = default) =>
                base.ReadAsync(buffer[..1], cancellationToken);
        }

        [Fact]
        public async Task ChunkedVersionedShutdownAndEndOfStreamAreDistinct()
        {
            using var command = new OneCharacterReader(RouterStartSpec.ShutdownCommand + "\r\n");
            Assert.Equal(RouterOwnerControlReason.ShutdownRequested,
                await RouterOwnerControl.WaitAsync(command, CancellationToken.None));
            using var closed = new StringReader("");
            Assert.Equal(RouterOwnerControlReason.InputClosed,
                await RouterOwnerControl.WaitAsync(closed, CancellationToken.None));
        }

        [Theory]
        [InlineData("shutdown\n")]
        [InlineData("AIMO_ROUTER_OWNER_V2 shutdown\n")]
        [InlineData("AIMO_ROUTER_OWNER_V1 restart\n")]
        public async Task UnrecognizedControlDoesNotBecomeACommand(string text)
        {
            using var input = new StringReader(text);
            await Assert.ThrowsAsync<InvalidDataException>(() => RouterOwnerControl.WaitAsync(input, CancellationToken.None));
        }

        [Fact]
        public async Task OversizedInputIsRejectedWithoutWaitingForANewline()
        {
            using var input = new StringReader(new string('x', RouterOwnerControl.MaxLineCharacters + 1));
            await Assert.ThrowsAsync<InvalidDataException>(() => RouterOwnerControl.WaitAsync(input, CancellationToken.None));
        }

        [Fact]
        public async Task ParentExitOrControlClosureCanEndTheLifetime()
        {
            var pending = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            await RouterOwnerControl.WaitForEitherAsync(Task.CompletedTask, pending.Task).WaitAsync(TimeSpan.FromSeconds(1));
            await RouterOwnerControl.WaitForEitherAsync(pending.Task, Task.CompletedTask).WaitAsync(TimeSpan.FromSeconds(1));
            await Assert.ThrowsAsync<IOException>(() => RouterOwnerControl.WaitForEitherAsync(
                pending.Task, Task.FromException(new IOException("broken owner input"))));
        }

        [Fact]
        public void ManagedArgumentsRetainTheSupervisorIdentityAndNoCloudCredentials()
        {
            Assert.Equal(new[] { "--owner-pid", "123", "--stdio-control" }, RouterStartSpec.ManagedArguments(123));
            Assert.Throws<ArgumentOutOfRangeException>(() => RouterStartSpec.ManagedArguments(0));
        }
    }
}
