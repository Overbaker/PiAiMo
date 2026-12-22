// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Router.Core;
using AiMo.Router.Core.Abstractions;
using AiMo.Router.Tests.Support;
using CsCheck;

namespace AiMo.Router.Tests;

/// <summary>
/// 取消必须贯通到宿主(task 5.9–5.11)。
///
/// 这里的核心断言只有一句:**取消之后宿主必须收到过 CancelRun**。
/// 从前整条链路根本没有发出取消的方法 —— 客户端取消只是把本地的读中断掉,
/// 宿主浑然不知,继续跑到底并改动用户的文档。那种"取消"是一句谎话,而它不会让任何断言变红。
/// </summary>
public class CancellationPropagationTests
{
    static (RouterExecutionService Router, FakeHostTransport Host, FakeScriptCompiler Compiler) Build()
    {
        var host = new FakeHostTransport();
        var compiler = new FakeScriptCompiler();
        var router = new RouterExecutionService(host, compiler, timeouts: TestTimeouts.Fast);
        router.Lifecycle.TryBeginListening();
        return (router, host, compiler);
    }

    [Fact]
    public async Task CancelDuringHostExecution_ReachesTheHost()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            var started = new TaskCompletionSource();
            host.Execute = async (request, _) =>
            {
                started.TrySetResult();
                await Task.Delay(Timeout.Infinite, CancellationToken.None);
                return ExecutionReport.Succeeded(request.RunId);
            };

            SkillRunRequest request = Requests.Code();
            Task<ExecutionReport> run = router.ExecuteAsync(request, CancellationToken.None);
            await started.Task;

            Assert.Equal(CancelRunOutcome.Accepted, router.CancelRun(request.RunId));
            ExecutionReport report = await run;

            Assert.Equal(ExecutionStatus.Cancelled, report.Status);
            Assert.Equal(SkillErrorCodes.ExecutionCancelled, report.ErrorCode);
            Assert.Contains(request.RunId, host.CancelledRuns);
        }
    }

    /// <summary>宿主自己给出的终态比 router 编的更真实 —— 只要它在排空窗口内到达就用它。</summary>
    [Fact]
    public async Task HostTerminalDuringDrain_Wins()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            var started = new TaskCompletionSource();
            var release = new TaskCompletionSource();
            host.Execute = async (request, _) =>
            {
                started.TrySetResult();
                await release.Task;
                return ExecutionReport.Fault(
                    request.RunId, ExecutionStatus.Cancelled, SkillErrorCodes.ExecutionCancelled, "host acknowledged");
            };

            SkillRunRequest request = Requests.Code();
            Task<ExecutionReport> run = router.ExecuteAsync(request, CancellationToken.None);
            await started.Task;

            router.CancelRun(request.RunId);
            while (host.CancelledRuns.Count == 0) await Task.Delay(5);
            release.SetResult();

            ExecutionReport report = await run;
            Assert.Equal("host acknowledged", report.ErrorDetail);
        }
    }

    /// <summary>编译中被取消:不得发射产物,也不该走到执行。</summary>
    [Fact]
    public async Task CancelDuringCompilation_NeverExecutes()
    {
        (RouterExecutionService router, FakeHostTransport host, FakeScriptCompiler compiler) = Build();
        using (router)
        {
            var compiling = new TaskCompletionSource();
            compiler.Delay = async token =>
            {
                compiling.TrySetResult();
                await Task.Delay(Timeout.Infinite, token);
            };
            int executed = 0;
            host.Execute = (request, _) =>
            {
                Interlocked.Increment(ref executed);
                return Task.FromResult(ExecutionReport.Succeeded(request.RunId));
            };

            SkillRunRequest request = Requests.Code();
            Task<ExecutionReport> run = router.ExecuteAsync(request, CancellationToken.None);
            await compiling.Task;

            router.CancelRun(request.RunId);
            ExecutionReport report = await run;

            Assert.Equal(ExecutionStatus.Cancelled, report.Status);
            Assert.Equal(0, executed);
        }
    }

    /// <summary>
    /// 截止时间到了是 <c>TimedOut</c>,不是 <c>Cancelled</c>。两者都是"没跑完",
    /// 但对调用方意味着完全不同的下一步:一个该加时间重试,一个是它自己叫停的。
    /// </summary>
    [Fact]
    public async Task DeadlineExpiry_IsTimedOut_NotCancelled()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            host.Execute = async (request, _) =>
            {
                await Task.Delay(Timeout.Infinite, CancellationToken.None);
                return ExecutionReport.Succeeded(request.RunId);
            };

            SkillRunRequest request = Requests.Code();
            // 2 秒而非 200 毫秒:请求进宿主之前要先过一次 Roslyn 解析,首次调用光 JIT 就够花掉几百毫秒。
            // 定得太紧,截止时间会在**建会话之前**就到,于是这条断言测的是另一段代码。
            request.DeadlineUtc = DateTimeOffset.UtcNow.AddSeconds(2);

            ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.Equal(ExecutionStatus.TimedOut, report.Status);
            Assert.Equal(SkillErrorCodes.ExecutionTimedOut, report.ErrorCode);
            Assert.Contains(request.RunId, host.CancelledRuns);
        }
    }

    /// <summary>
    /// PBT(task 5.11):在**建会话前 / 编译中 / 执行中**分别注入取消。
    /// 无论落在哪一段,终态都恰好一份、都是 <c>Cancelled</c>,且都能经 <c>GetRun</c> 取回;
    /// 走到过宿主执行的那一段,宿主必须收到过取消。
    /// </summary>
    [Fact]
    public void CancellationAtAnyStage_YieldsExactlyOneCancelledTerminal() =>
        Gen.Int[0, 2].Sample(stage =>
        {
            (RouterExecutionService router, FakeHostTransport host, FakeScriptCompiler compiler) = Build();
            using (router)
            {
                var reached = new TaskCompletionSource();

                if (stage == 1)
                {
                    compiler.Delay = async token =>
                    {
                        reached.TrySetResult();
                        await Task.Delay(Timeout.Infinite, token);
                    };
                }
                host.Execute = async (request, _) =>
                {
                    reached.TrySetResult();
                    await Task.Delay(Timeout.Infinite, CancellationToken.None);
                    return ExecutionReport.Succeeded(request.RunId);
                };

                SkillRunRequest request = Requests.Code();
                using var external = new CancellationTokenSource();
                Task<ExecutionReport> run;

                if (stage == 0)
                {
                    // 建会话之前就被取消。这一段还没有 RunId 可以 CancelRun —— run 尚未受理 ——
                    // 故取消只能从调用方那条令牌进来,而那正是 router 关停走的同一条路。
                    external.Cancel();
                    run = router.ExecuteAsync(request, external.Token);
                }
                else
                {
                    run = router.ExecuteAsync(request, external.Token);
                    Assert.True(reached.Task.Wait(TimeSpan.FromSeconds(10)), "never reached the injection point");
                    Assert.Equal(CancelRunOutcome.Accepted, router.CancelRun(request.RunId));
                }

                ExecutionReport report = run.GetAwaiter().GetResult();

                Assert.Equal(ExecutionStatus.Cancelled, report.Status);
                Assert.Equal(SkillErrorCodes.ExecutionCancelled, report.ErrorCode);
                Assert.NotNull(router.GetRun(request.RunId));

                switch (stage)
                {
                    case 0:
                        Assert.Equal(0, host.OpenedSessions);
                        Assert.Equal(0, compiler.Compilations);
                        break;
                    case 1:
                        Assert.Empty(host.CancelledRuns);   // 还没轮到宿主执行,没有什么可让它取消
                        break;
                    default:
                        Assert.Contains(request.RunId, host.CancelledRuns);
                        break;
                }
            }
        }, iter: 24);
}
