// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO.Pipes;
using AiMo.Common.Session;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Router.Core.Abstractions;
using AiMo.Router.NamedPipes;

namespace AiMo.Router.Tests;

/// <summary>
/// 真管道往返 —— **不与其他集合并行**。
///
/// 产品侧的连接预算是 <c>ControlPipeClient.ConnectTimeoutMilliseconds</c>（3 秒），这是个
/// 刻意的产品决定，测试不该为了自己好过而放宽它。但整套测试并行跑满 CPU 时，服务端的
/// <c>WaitForConnectionAsync</c> 续体未必能在 3 秒内被调度 —— 于是这条测试间歇性地
/// 以「连不上」失败，而失败耗时恰好是 3 秒超时加开销。
///
/// 先前试过在测试内加就绪握手：那只缩小了窗口，没有消除争用（6 次里仍红 2 次）。
/// 真正的原因是**争用**，所以解法也在调度层，不在测试代码里。
/// </summary>
[CollectionDefinition(nameof(RealPipeRoundTrips), DisableParallelization = true)]
public class RealPipeRoundTrips
{
}

[Collection(nameof(RealPipeRoundTrips))]
public class NamedPipeHostTransportTests
{
    [Theory]
    [InlineData(false, ControlPipeProtocol.CreateSessionVerb)]
    [InlineData(true, ControlPipeProtocol.ResumeSessionVerb)]
    public async Task BeginSession_ChoosesTheControlVerbFromTargetHandlePresence(
        bool resume, string expectedVerb)
    {
        // theory case 与整套测试都可能并行执行；每例独占一条实例管道，避免彼此抢连接。
        var hostId = Guid.NewGuid();
        var fullSessionId = new ControlSessionId("4d2e0b19111111111111111111111111");
        TargetHandle resumeHandle = TargetHandle.Create(
            TargetKind.Rhino, hostId, Guid.Empty, Guid.Empty, fullSessionId);
        TargetHandle? targetHandle = resume ? resumeHandle : null;
        HostEndpoint endpoint = resume
            ? HostEndpoint.FromShort(ControlTarget.Rhino, resumeHandle.Host)
            : new HostEndpoint(ControlTarget.Rhino, hostId);
        string pipeName = endpoint.PipeNameForCurrentUser();

        await using var server = new NamedPipeServerStream(
            pipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        ControlRequestFrame? received = null;
        // 服务端**就绪之后**客户端才连。先前直接起 ServeAsync() 就往下走:
        // 服务端未必已经进入 WaitForConnectionAsync,而 maxInstances=1 的管道在那之前
        // 未必接受连接 —— 表现为客户端连接超时,且只在整套并发跑时偶发。
        var listening = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        Task serve = ServeAsync();
        await listening.Task.WaitAsync(timeout.Token);

        async Task ServeAsync()
        {
            Task connection = server.WaitForConnectionAsync(timeout.Token);
            listening.SetResult();
            await connection;
            string raw = await PipeFraming.ReadAsync(server, timeout.Token) ?? "";
            Assert.True(ControlPipeProtocol.TryParseRequest(raw, out ControlRequestFrame frame));
            received = frame;
            await PipeFraming.WriteAsync(server, ControlPipeProtocol.BuildSessionResponse(
                "execution-pipe-not-connected-by-begin",
                new SkillRunTargetInfo(),
                fullSessionId.Value), timeout.Token);
        }

        var transport = new NamedPipeHostTransport();
        IHostControlSession session = await transport.BeginSessionAsync(new HostSessionRequest(
            endpoint,
            Guid.Empty,
            Guid.Empty,
            "",
            Guid.Empty,
            Guid.NewGuid(),
            "agent-1",
            "conv-1",
            TargetScope.RhinoDocument,
            targetHandle), timeout.Token);
        await serve;

        Assert.Equal(expectedVerb, received!.Verb);
        Assert.Equal(resume ? resumeHandle.Session : "", received.ControlSessionId);
        Assert.Equal(fullSessionId, session.ControlSessionId);
    }
}
