// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Router;
using AiMo.Common.Transport;
using AiMo.Router.Core;
using AiMo.Router.Dispatch;
using AiMo.Router.NamedPipes;
using AiMo.Router.Tests.Support;

namespace AiMo.Router.Tests;

/// <summary>
/// 动词路由与拒绝语义(task 6.7)。派发器不含任何管道代码,所以这一整层在无宿主的机器上被真正跑到 ——
/// 而它恰恰是最容易长歪、又最难在真机上复现的部分。
/// </summary>
public class RouterDispatcherTests
{
    static (RouterRequestDispatcher Dispatcher, RouterExecutionService Router, FakeHostTransport Host) Build()
    {
        var host = new FakeHostTransport();
        var router = new RouterExecutionService(host, new FakeScriptCompiler(), timeouts: TestTimeouts.Fast);
        router.Lifecycle.TryBeginListening();
        return (new RouterRequestDispatcher(router, new FakeHostDiscovery()), router, host);
    }

    static RouterRequestFrame Frame(string verb) => new()
    {
        V = RouterControlPipeProtocol.Version,
        Verb = verb,
        RequestId = Guid.NewGuid(),
    };

    /// <summary>
    /// 宿主面动词被拒的**码必须与"拼错了动词"不同**。合并成一个 UnknownRequest 也能挡住,
    /// 但那样就分不清「客户端手滑」与「客户端在试图绕过 router 直连宿主要一条会话管道」。
    /// </summary>
    [Theory]
    [InlineData(ControlPipeProtocol.CreateSessionVerb)]
    [InlineData(ControlPipeProtocol.ResumeSessionVerb)]
    public async Task HostFacingVerbs_AreRefusedAsUnauthorized(string verb)
    {
        (RouterRequestDispatcher dispatcher, RouterExecutionService router, _) = Build();
        using (router)
        {
            RouterResponseFrame response = await dispatcher.DispatchAsync(Frame(verb), CancellationToken.None);

            Assert.Equal(RouterResponseKind.Error, response.Kind);
            Assert.Equal(ControlPipeProtocol.StatusUnauthorizedClient, response.Code);
            Assert.NotEqual(ControlPipeProtocol.StatusUnknownRequest, response.Code);
        }
    }

    [Fact]
    public async Task UnknownVerb_IsUnknownRequest()
    {
        (RouterRequestDispatcher dispatcher, RouterExecutionService router, _) = Build();
        using (router)
        {
            RouterResponseFrame response = await dispatcher.DispatchAsync(Frame("Exceute"), CancellationToken.None);

            Assert.Equal(ControlPipeProtocol.StatusUnknownRequest, response.Code);
        }
    }

    [Fact]
    public async Task Execute_ReturnsTheTerminalReport_AndEchoesTheRequestId()
    {
        (RouterRequestDispatcher dispatcher, RouterExecutionService router, _) = Build();
        using (router)
        {
            SkillRunRequest run = Requests.Code();
            RouterRequestFrame frame = Frame(RouterControlPipeProtocol.ExecuteVerb);
            frame.Execute = new RouterExecuteRequest { Run = run };

            RouterResponseFrame response = await dispatcher.DispatchAsync(frame, CancellationToken.None);

            Assert.Equal(RouterResponseKind.Result, response.Kind);
            Assert.Equal(frame.RequestId, response.RequestId);
            Assert.True(response.Execution!.Success);
            Assert.Equal(run.RunId, response.Execution.RunId);
        }
    }

    [Fact]
    public async Task ExecuteWithoutPayload_IsInvalidRequest_NotACrash()
    {
        (RouterRequestDispatcher dispatcher, RouterExecutionService router, _) = Build();
        using (router)
        {
            RouterResponseFrame response = await dispatcher.DispatchAsync(
                Frame(RouterControlPipeProtocol.ExecuteVerb), CancellationToken.None);

            Assert.Equal(RouterResponseKind.Error, response.Kind);
            Assert.Equal(SkillErrorCodes.InvalidRequest, response.Code);
        }
    }

    [Fact]
    public async Task GetRun_RetrievesTheTerminalAfterTheFact_AndSaysSoWhenUnknown()
    {
        (RouterRequestDispatcher dispatcher, RouterExecutionService router, _) = Build();
        using (router)
        {
            SkillRunRequest run = Requests.Code();
            RouterRequestFrame execute = Frame(RouterControlPipeProtocol.ExecuteVerb);
            execute.Execute = new RouterExecuteRequest { Run = run };
            await dispatcher.DispatchAsync(execute, CancellationToken.None);

            RouterRequestFrame get = Frame(RouterControlPipeProtocol.GetRunVerb);
            get.RunId = run.RunId;
            RouterResponseFrame found = await dispatcher.DispatchAsync(get, CancellationToken.None);

            Assert.Equal(RouterResponseKind.Status, found.Kind);
            Assert.Equal("Terminal", found.Run!.State);
            Assert.True(found.Run.Report!.Success);

            RouterRequestFrame missing = Frame(RouterControlPipeProtocol.GetRunVerb);
            missing.RunId = Guid.NewGuid();
            RouterResponseFrame absent = await dispatcher.DispatchAsync(missing, CancellationToken.None);

            Assert.Equal(RouterResponseKind.Error, absent.Kind);
            Assert.Equal(SkillErrorCodes.RunNotFound, absent.Code);
        }
    }

    [Fact]
    public async Task CancelRun_OnAnUnknownRun_IsRunNotFound()
    {
        (RouterRequestDispatcher dispatcher, RouterExecutionService router, _) = Build();
        using (router)
        {
            RouterRequestFrame cancel = Frame(RouterControlPipeProtocol.CancelRunVerb);
            cancel.RunId = Guid.NewGuid();

            RouterResponseFrame response = await dispatcher.DispatchAsync(cancel, CancellationToken.None);

            Assert.Equal(SkillErrorCodes.RunNotFound, response.Code);
        }
    }

    [Fact]
    public async Task Status_ReportsBoundedCountersOnly()
    {
        (RouterRequestDispatcher dispatcher, RouterExecutionService router, _) = Build();
        using (router)
        {
            RouterResponseFrame response = await dispatcher.DispatchAsync(
                Frame(RouterControlPipeProtocol.StatusVerb), CancellationToken.None);

            Assert.Equal(RouterResponseKind.Status, response.Kind);
            Assert.Equal("Listening", response.Router!.State);
            Assert.Equal(16, response.Router.MaxActiveRuns);
            Assert.Equal(0, response.Router.ActiveRuns);
        }
    }

    /// <summary>
    /// compose 的终态必须挂在 **compose 自己的** RunId 上。
    /// 用某一步的报告直接充当终态,`GetRun(composeRunId)` 就会回一份 RunId 对不上的报告 ——
    /// 而调用方问的正是那个 id,它没有别的东西可以对账。
    /// </summary>
    [Fact]
    public async Task ComposeTerminal_IsFiledUnderTheComposeRunId()
    {
        (RouterRequestDispatcher dispatcher, RouterExecutionService router, _) = Build();
        using (router)
        {
            RouterRequestFrame frame = Frame(RouterControlPipeProtocol.ComposeVerb);
            frame.Compose = new RouterComposeRequest
            {
                RunId = Guid.NewGuid(),
                HostInstanceId = Requests.HostInstance,
                Action = "ComponentScaffold",
                Spec = Newtonsoft.Json.Linq.JObject.Parse("""
{
  "displayLabel": "Probe",
  "summary": "Scaffold only.",
  "inputs": [],
  "outputs": [],
  "body": [ "Result = 1;" ]
}
"""),
                DeadlineUtc = DateTimeOffset.UtcNow.AddMinutes(1),
            };

            RouterResponseFrame response = await dispatcher.DispatchAsync(frame, CancellationToken.None);
            Assert.Equal(RouterResponseKind.Result, response.Kind);

            RouterRequestFrame get = Frame(RouterControlPipeProtocol.GetRunVerb);
            get.RunId = frame.Compose.RunId;
            RouterResponseFrame found = await dispatcher.DispatchAsync(get, CancellationToken.None);

            Assert.Equal(frame.Compose.RunId, found.Run!.RunId);
            Assert.Equal(frame.Compose.RunId, found.Run.Report!.RunId);
        }
    }

    [Fact]
    public void MalformedFrame_StillProducesAnAnswerableError()
    {
        RouterResponseFrame response = RouterRequestDispatcher.Malformed("bad frame");

        Assert.Equal(RouterResponseKind.Error, response.Kind);
        Assert.Equal(SkillErrorCodes.InvalidRequest, response.Code);
        Assert.Equal(RouterControlPipeProtocol.Version, response.V);
    }
}
