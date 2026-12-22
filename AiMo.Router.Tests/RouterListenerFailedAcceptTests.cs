// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO.Pipes;
using AiMo.Router.Core;
using AiMo.Router.Dispatch;
using AiMo.Router.NamedPipes;
using AiMo.Router.Tests.Support;

namespace AiMo.Router.Tests
{
    public class RouterListenerFailedAcceptTests
    {
        [Fact]
        public async Task ACreatedPipeThatCannotBeginAcceptingIsNotReady()
        {
            using var router = new RouterExecutionService(new FakeHostTransport(), new FakeScriptCompiler());
            string name = "aimo-accept-failed-" + Guid.NewGuid().ToString("N");
            await using var server = new RouterPipeServer(new RouterRequestDispatcher(router, new FakeHostDiscovery()), name)
            {
                ListenerFactory = () =>
                {
                    var pipe = new NamedPipeServerStream(name, PipeDirection.InOut,
                        NamedPipeServerStream.MaxAllowedServerInstances, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
                    pipe.Dispose();
                    return pipe;
                },
            };
#pragma warning disable CA1416 // The internal test factory uses portable pipes.
            server.Start();
#pragma warning restore CA1416
            await Assert.ThrowsAsync<IOException>(() => server.Ready.WaitAsync(TimeSpan.FromSeconds(5)));
        }
    }
}
