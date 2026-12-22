// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Router.Core;
using AiMo.Router.Core.Abstractions;
using AiMo.Router.NamedPipes;
using AiMo.Router.Tests.Golden;
using AiMo.Compile;
using Xunit.Abstractions;
using AiMo.TestSupport;

namespace AiMo.Router.Tests;

/// <summary>
/// **真正的黄金输出回归门**:把录下的每一条请求经 Router 重放一次,与录制时的输出逐字段比对。
///
/// 这条用例存在的理由是一个很容易犯的错:一整套黄金输出测试可以只做两件事 ——
/// 校验基线的元数据、再把每条记录**和它自己**比一遍 —— 然后全绿。
/// 那样的话 Router 就算对每个请求都返回失败,也没有任何断言会变红,
/// 因为**从来没有人真的调用过 Router**。
///
/// 它需要一台跑着 Rhino 与 Grasshopper 的 Windows 机器。v3 快照录制前整道门静态跳过;
/// task 7.5 录完并摘掉 <c>Skip</c> 后,真机上跑整套测试即自动生效。
/// </summary>
public class RouterBaselineReplayTests
{
    static readonly string RepoRoot = RepoLayout.Root;

    readonly ITestOutputHelper output;

    public RouterBaselineReplayTests(ITestOutputHelper output) => this.output = output;

    [Support.WindowsFact]
    public async Task RouterReproducesEveryGoldenSample()
    {
        string path = RouterGoldenBaseline.PathUnder(RepoRoot);

        // 缺文件不再早退而是判红:早退会被 xUnit 记成通过,于是摘掉上面的 Skip 却没录基线时,
        // 这道门会重新变回"绿着但什么都没做"——正是这次要修掉的那个毛病。
        Assert.True(File.Exists(path),
            $"v3 黄金输出基线不存在: {path}。请先按 task 7.5 录制基线,再摘掉此用例的 Skip。");

        // 平台判定已上移到 `[WindowsFact]`(见 Support/WindowsFact.cs):非 Windows 上这条用例
        // **报 Skipped**,而不是像原先那条早退那样被记成通过。这里因此不再需要任何平台分支 ——
        // 留一条 `return` 在这儿,等于把刚修掉的假绿又放回来。
        RouterGoldenBaseline baseline = RouterGoldenBaseline.Load(path);

        var artifacts = new CompilationArtifactStore(AiMo.Common.Paths.PathManager.TempDllFolder);
        using var router = new RouterExecutionService(
            new NamedPipeHostTransport(),
            new RoslynScriptCompiler(new RhinoScriptsCompiler(new CompilationCache(), artifacts)));
        router.Lifecycle.TryBeginListening();

        var failures = new List<string>();
        var skipped = new List<string>();
        int replayed = 0;

        foreach (RouterGoldenSample sample in baseline.Samples)
        {
            // composer lane 的输出不是 ExecutionReport,由 ComposerRuntimeTests 覆盖其行为;
            // 而且它的基线只有在 pre-4.7 构建上录才有独立性(见 tasks.md 块 A 的说明)。
            if (sample.IsComposerLane) continue;

            // 环境态样本(租约被占、客户端不回传目标)的报告不是请求的函数,重放同一个请求
            // 只会得到成功,然后被记成偏离录制快照 —— 一条永远为假的警报。
            // 跳过它们,但**必须**写明理由:无声跳过与"忘了比"无从区分。
            if (!sample.IsReplayable)
            {
                Assert.False(string.IsNullOrWhiteSpace(sample.AmbientPrecondition),
                    $"Sample '{sample.Name}' is not replayable but says nothing about why. "
                    + "写出它依赖的环境前提,否则这条样本只是在悄悄地不被验证。");
                skipped.Add($"{sample.Name}: {sample.AmbientPrecondition}");
                continue;
            }

            // 每次重放换一个新的 RunId:注册表的幂等会把重复的 RunId 判成重试并直接回旧结果,
            // 于是"重放"会变成"读缓存",什么都没验到。
            SkillRunRequest request = sample.Request!;
            Guid replayRunId = Guid.NewGuid();
            request.RunId = replayRunId;

            // 截止时间不能一律推到未来:一条录制时就已过期的样本,**全部前提**就是它已经过期。
            // 把它改到 +2 分钟,Router 会正常跑完并成功,于是这条样本每次都被记成不一致 ——
            // 而被测代码完全正确。前提从数据里重建(录制时它就在录制时刻之前),
            // 而不是从"我们期待哪个错误码"倒推,否则断言测的是自己的假设。
            //
            // **当前没有任何样本会走进这个分支**(task 11.19):`rhino-code-request-expired`
            // 已移出自动录制 —— 过期请求在帧解析层就被拒,压根产不出 `ExecutionReport`。
            // 留着不删是因为这段逻辑本身是对的、代价为零,而"录制时已过期"这个前提随时可能回来;
            // 删掉它,那样的样本会被悄悄推到 +2 分钟然后每次都判不一致。
            bool recordedAsExpired = request.DeadlineUtc <= baseline.RecordedAtUtc;
            request.DeadlineUtc = recordedAsExpired
                ? DateTimeOffset.UtcNow.AddSeconds(-5)
                : DateTimeOffset.UtcNow.AddMinutes(2);

            ExecutionReport actual = await router.ExecuteAsync(request, CancellationToken.None);
            replayed++;

            Assert.True(actual.RunId == replayRunId,
                $"样本 '{sample.Name}' 的报告 RunId 为 {actual.RunId},与请求 RunId {replayRunId} 不一致。");

            if (actual.Success != sample.ExpectSuccess)
            {
                failures.Add($"{sample.Name}: expected Success={sample.ExpectSuccess} but got {actual.Success} "
                    + $"({actual.ErrorCode} {actual.ErrorDetail})");
                continue;
            }

            IReadOnlyList<ReportDifference> differences = ExecutionReportComparer.Compare(sample.Report!, actual);
            foreach (ReportDifference difference in differences)
            {
                failures.Add($"{sample.Name} -> {difference}");
            }
        }

        // 覆盖面写进测试输出。"跳了几条、为什么"不说出来的话,一次只重放了两条样本的运行
        // 与一次跑满的运行长得一模一样 —— 而前者几乎什么都没验。
        output.WriteLine($"replayed {replayed} sample(s); skipped {skipped.Count}:");
        foreach (string line in skipped) output.WriteLine("  - " + line);

        Assert.True(replayed > 0, "baseline carries no replayable skill-lane sample");
        Assert.True(failures.Count == 0,
            $"Router diverged from the recorded golden output on {replayed} replays:{Environment.NewLine}"
                + string.Join(Environment.NewLine, failures));
    }
}
