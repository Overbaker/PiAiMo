// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO.Pipes;
using AiMo.Router.Core;
using AiMo.Router.Dispatch;
using AiMo.Router.NamedPipes;
using AiMo.Router.Tests.Support;

// The internal test factory supplies portable pipes; the production factory remains Windows-only.
#pragma warning disable CA1416

namespace AiMo.Router.Tests
{
    public class RouterListenerReadinessTests
    {
        static RouterExecutionService Router() => new(new FakeHostTransport(), new FakeScriptCompiler());
        static string PipeName() => "aimo-ready-" + Guid.NewGuid().ToString("N");
        static NamedPipeServerStream Pipe(string name) => new(name, PipeDirection.InOut,
            NamedPipeServerStream.MaxAllowedServerInstances, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
        static RouterRequestDispatcher Dispatcher(RouterExecutionService router) => new(router, new FakeHostDiscovery());

        [Fact]
        public async Task SchedulingAListenerDoesNotReportReadyBeforeBinding()
        {
            using var router = Router();
            using var allowBinding = new ManualResetEventSlim();
            var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            string name = PipeName();
            await using var server = new RouterPipeServer(Dispatcher(router), name)
            {
                ListenerFactory = () =>
                {
                    entered.TrySetResult();
                    if (!allowBinding.Wait(TimeSpan.FromSeconds(5))) throw new TimeoutException();
                    return Pipe(name);
                },
            };
            server.Start();
            try
            {
                await entered.Task.WaitAsync(TimeSpan.FromSeconds(5));
                Assert.False(server.Ready.IsCompleted);
            }
            finally { allowBinding.Set(); }
            await server.Ready.WaitAsync(TimeSpan.FromSeconds(5));
            using var client = new NamedPipeClientStream(".", name, PipeDirection.InOut, PipeOptions.Asynchronous);
            await client.ConnectAsync(5000);
            Assert.True(client.IsConnected);
        }

        [Fact]
        public async Task PersistentCreationFailureRejectsReadinessAndStopsReplacement()
        {
            using var router = Router();
            int attempts = 0;
            await using var server = new RouterPipeServer(Dispatcher(router), PipeName())
            {
                ListenerFactory = () =>
                {
                    Interlocked.Increment(ref attempts);
                    throw new IOException("simulated listener creation failure");
                },
            };
            server.Start();
            await server.ListenerFailure.WaitAsync(TimeSpan.FromSeconds(5));
            await Assert.ThrowsAsync<IOException>(() => server.Ready.WaitAsync(TimeSpan.FromSeconds(5)));
            await server.DisposeAsync();
            Assert.InRange(attempts, 9, 12);
        }

        [Fact]
        public async Task TransientFailureCanStillReachReadiness()
        {
            using var router = Router();
            int attempts = 0;
            string name = PipeName();
            await using var server = new RouterPipeServer(Dispatcher(router), name)
            {
                ListenerFactory = () => Interlocked.Increment(ref attempts) <= 2
                    ? throw new IOException("transient startup failure") : Pipe(name),
            };
            server.Start();
            await server.Ready.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.False(server.ListenerFailure.IsCompleted);
        }

        [Fact]
        public async Task DisposalBeforeStartupSettlesWaitersAndRejectsStartup()
        {
            using var router = Router();
            var server = new RouterPipeServer(Dispatcher(router), PipeName());
            await server.DisposeAsync();
            Assert.True(server.Ready.IsCanceled);
            Assert.True(server.ListenerFailure.IsCanceled);
            Assert.Throws<ObjectDisposedException>(server.Start);
            await server.DisposeAsync();
        }

        [Fact]
        public async Task DisposalWinsOverALateListenerBinding()
        {
            using var router = Router();
            using var allowBinding = new ManualResetEventSlim();
            var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            string name = PipeName();
            await using var server = new RouterPipeServer(Dispatcher(router), name)
            {
                ListenerFactory = () =>
                {
                    entered.TrySetResult();
                    if (!allowBinding.Wait(TimeSpan.FromSeconds(5))) throw new TimeoutException();
                    return Pipe(name);
                },
            };
            server.Start();
            Task dispose;
            try
            {
                await entered.Task.WaitAsync(TimeSpan.FromSeconds(5));
                dispose = server.DisposeAsync().AsTask();
                Assert.True(server.Ready.IsCanceled);
            }
            finally { allowBinding.Set(); }
            await dispose.WaitAsync(TimeSpan.FromSeconds(5));
            Assert.True(server.Ready.IsCanceled);
        }

        [Fact]
        public async Task ASecondStartCannotDoubleTheListenerPool()
        {
            using var router = Router();
            string name = PipeName();
            await using var server = new RouterPipeServer(Dispatcher(router), name) { ListenerFactory = () => Pipe(name) };
            server.Start();
            Assert.Throws<InvalidOperationException>(server.Start);
            await server.Ready.WaitAsync(TimeSpan.FromSeconds(5));
        }
    }
}
