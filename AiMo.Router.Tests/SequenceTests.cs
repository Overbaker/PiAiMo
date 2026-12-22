// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using AiMo.Router.Core;
using AiMo.Router.Core.Sequence;
using AiMo.Router.Tests.Support;
using Newtonsoft.Json.Linq;
using Xunit;

namespace AiMo.Router.Tests;

/// <summary>
/// `Sequence` 动词的本机可验证面。
///
/// 它是 composer 那台编排机去掉三处写死的结果，所以这里守的正是那三处：
/// **步骤是数据**（不是字面代码）、**每步可选 Kind**（不是恒 GhCode）、
/// **失败策略由请求声明**（不是硬编码的 `finally`）。
/// 再加上从 composer 上提来的那把目标锁 —— 它本来就是"整个序列期间不释放"的那一个。
/// </summary>
public class SequenceTests
{
    // —— 目标锁（从 ComposerTests 上提；不变量未变，只是归属变了）——

    [Fact]
    public void Target_lock_keeps_the_same_key_across_steps()
    {
        var documentId = Guid.NewGuid();
        var instanceId = Guid.NewGuid();
        var sequenceLock = new SequenceTargetLock();

        sequenceLock.Observe(ReportWithTarget(documentId, instanceId));
        sequenceLock.Observe(ReportWithTarget(documentId, instanceId));

        Assert.Equal(instanceId, sequenceLock.Target!.InstanceId);
    }

    [Fact]
    public void Target_lock_rejects_drift_between_steps()
    {
        var documentId = Guid.NewGuid();
        var sequenceLock = new SequenceTargetLock();
        sequenceLock.Observe(ReportWithTarget(documentId, Guid.NewGuid()));

        var drift = Assert.Throws<SequenceFailure>(
            () => sequenceLock.Observe(ReportWithTarget(documentId, Guid.NewGuid())));
        Assert.Equal(SkillErrorCodes.TargetChanged, drift.Code);
    }

    [Fact]
    public void Target_lock_rejects_a_first_report_without_target_metadata()
    {
        var missing = Assert.Throws<SequenceFailure>(
            () => new SequenceTargetLock().Observe(ExecutionReport.Succeeded(Guid.NewGuid())));
        Assert.Equal(SkillErrorCodes.TargetInfoMissing, missing.Code);
    }

    // —— 混排与聚合 ——

    /// <summary>
    /// 判据 3 的本机部分：一次调用跑完混排的多步，返回**一份**聚合结果。
    /// 每步的 <c>Kind</c> 必须原样传到执行路径上 —— 恒发 GhCode 正是 composer 的那处写死。
    /// </summary>
    [Fact]
    public async Task Mixed_steps_run_in_order_and_return_one_aggregate()
    {
        var seen = new List<SkillRunRequest>();
        SequenceResult result = await Run(
            Command(
                Requests.OperationStep("get_objects"),
                Requests.CodeStep(),
                Requests.OperationStep("modify_object")),
            (request, _) =>
            {
                seen.Add(request);
                return Task.FromResult(SucceededWithTarget(request.RunId));
            });

        Assert.True(result.Ok);
        Assert.Equal(3, result.CompletedSteps);
        Assert.Equal(-1, result.FailedStepIndex);
        Assert.Equal(3, result.Reports.Length);
        Assert.Equal(
            new[] { ExecutionKind.Operation, ExecutionKind.CSharpCode, ExecutionKind.Operation },
            seen.Select(x => x.Kind));
        Assert.Equal(new[] { "get_objects", "", "modify_object" }, seen.Select(x => x.OperationName));
    }

    /// <summary>
    /// 每一步都是**独立的一次运行**（独立 RunId），身份与 deadline 逐步透传。
    /// 漏带身份时 router 会在建会话之前判 InvalidRequest —— composer 踩过这个坑。
    /// </summary>
    [Fact]
    public async Task Every_step_gets_its_own_run_id_but_carries_the_sequence_identity()
    {
        var seen = new List<SkillRunRequest>();
        SequenceCommand command = Command(
            Requests.OperationStep("get_objects"),
            Requests.OperationStep("undo"));

        await Run(command, (request, _) =>
        {
            seen.Add(request);
            return Task.FromResult(SucceededWithTarget(request.RunId));
        });

        Assert.Equal(2, seen.Select(x => x.RunId).Distinct().Count());
        Assert.NotEqual(command.RunId, seen[0].RunId);
        Assert.All(seen, x => Assert.Equal(command.AgentId, x.AgentId));
        Assert.All(seen, x => Assert.Equal(command.ConversationId, x.ConversationId));
        Assert.All(seen, x => Assert.Equal(command.HostInstanceId, x.HostInstanceId));
        Assert.All(seen, x => Assert.Equal(command.DeadlineUtc, x.DeadlineUtc));
    }

    // —— 失败策略（判据 4）——

    [Fact]
    public async Task Abort_stops_at_the_failing_step()
    {
        int calls = 0;
        SequenceResult result = await Run(
            Command(
                Requests.OperationStep("get_objects"),
                Requests.OperationStep("undo"),
                Requests.OperationStep("redo")),
            (request, _) =>
            {
                calls++;
                return Task.FromResult(calls == 2
                    ? ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed,
                        SkillErrorCodes.OperationExecutionFailed, "step b blew up")
                    : SucceededWithTarget(request.RunId));
            });

        Assert.False(result.Ok);
        Assert.Equal(2, calls);
        Assert.Equal(1, result.FailedStepIndex);
        Assert.Equal(1, result.CompletedSteps);
        Assert.Equal(SkillErrorCodes.OperationExecutionFailed, result.ErrorCode);
    }

    /// <summary>
    /// <c>Continue</c> 跑完全部步骤，但**整体仍判失败**，且报的是**第一个**失败步 ——
    /// 报最后一个会让调用方去查一个可能只是被前面拖垮的步骤。
    /// </summary>
    [Fact]
    public async Task Continue_runs_every_step_and_reports_the_first_failure()
    {
        int calls = 0;
        SequenceResult result = await Run(
            Command(SequenceFailurePolicy.Continue,
                Requests.OperationStep("get_objects"),
                Requests.OperationStep("undo"),
                Requests.OperationStep("redo")),
            (request, _) =>
            {
                calls++;
                return Task.FromResult(calls >= 2
                    ? ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed,
                        SkillErrorCodes.OperationExecutionFailed, $"step {calls} blew up")
                    : SucceededWithTarget(request.RunId));
            });

        Assert.False(result.Ok);
        Assert.Equal(3, calls);
        Assert.Equal(3, result.Reports.Length);
        Assert.Equal(1, result.FailedStepIndex);
        Assert.Equal(1, result.CompletedSteps);
    }

    /// <summary>
    /// 🔴 <c>Rollback</c> **在跑第一步之前就被拒**，并说明为什么。
    ///
    /// 本轮定案是每步各自一条 undo 记录、不做跨步事务；在那个前提下回滚前序步骤只能落到
    /// 全局 <c>RhinoDoc.Undo()</c> 上，而它撤的是最后一条记录、不保证是我们那条。
    /// 静默降级成"什么都不回滚"更坏：调用方声明了回滚、也收到了成功，却什么都没发生。
    /// </summary>
    [Fact]
    public async Task Rollback_is_refused_up_front_and_says_why()
    {
        int calls = 0;
        SequenceResult result = await Run(
            Command(SequenceFailurePolicy.Rollback, Requests.OperationStep("get_objects")),
            (request, _) =>
            {
                calls++;
                return Task.FromResult(SucceededWithTarget(request.RunId));
            });

        Assert.False(result.Ok);
        Assert.Equal(0, calls);
        Assert.Equal(SkillErrorCodes.InvalidRequest, result.ErrorCode);
        Assert.Contains("undo", result.ErrorDetail, StringComparison.OrdinalIgnoreCase);
    }

    // —— 目标锁贯穿整个序列（判据 3 后半）——

    [Fact]
    public async Task Target_drift_mid_sequence_fails_the_whole_thing()
    {
        var first = Guid.NewGuid();
        int calls = 0;
        SequenceResult result = await Run(
            Command(
                Requests.OperationStep("get_objects"),
                Requests.OperationStep("undo")),
            (request, _) =>
            {
                calls++;
                ExecutionReport report = ExecutionReport.Succeeded(request.RunId);
                report.TargetInfo = new SkillRunTargetInfo
                {
                    DocumentId = calls == 1 ? first : Guid.NewGuid(),
                    InstanceId = Guid.Empty,
                };
                return Task.FromResult(report);
            });

        Assert.False(result.Ok);
        Assert.Equal(SkillErrorCodes.TargetChanged, result.ErrorCode);
        Assert.Equal(1, result.FailedStepIndex);
    }

    /// <summary>锁定之后不再用调用方给的选择条件 —— 后续步骤必须打在同一份文档上。</summary>
    [Fact]
    public async Task Later_steps_target_the_locked_document_not_the_caller_selector()
    {
        var locked = Guid.NewGuid();
        var seen = new List<SkillRunRequest>();
        await Run(
            Command(
                Requests.OperationStep("get_objects"),
                Requests.OperationStep("undo")),
            (request, _) =>
            {
                seen.Add(request);
                ExecutionReport report = ExecutionReport.Succeeded(request.RunId);
                report.TargetInfo = new SkillRunTargetInfo { DocumentId = locked, InstanceId = Guid.Empty };
                return Task.FromResult(report);
            });

        Assert.Equal(Guid.Empty, seen[0].Target.DocumentId);
        Assert.Equal(locked, seen[1].Target.DocumentId);
    }

    // —— 形状校验：写歪的步骤必须在**碰文档之前**被拒 ——

    [Theory]
    [InlineData("operation without version")]
    [InlineData("operation carrying code")]
    [InlineData("code without code")]
    [InlineData("code naming an operation")]
    [InlineData("no steps at all")]
    public async Task Malformed_steps_are_refused_before_the_first_call(string shape)
    {
        int calls = 0;
        SequenceCommand command = shape == "no steps at all"
            ? Command()
            : Command(Requests.MalformedStep(shape));

        SequenceResult result = await Run(command, (request, _) =>
        {
            calls++;
            return Task.FromResult(SucceededWithTarget(request.RunId));
        });

        Assert.False(result.Ok);
        Assert.Equal(0, calls);
        Assert.Equal(SkillErrorCodes.InvalidRequest, result.ErrorCode);
    }

    // —— 经真正的 RouterExecutionService 跑（不是注入的假执行缝）——

    /// <summary>
    /// 🔴 **这条是真机撞出来的**（2026-08-31 windows-test-host，做 5.7 时）。
    ///
    /// 上面那些用例把执行缝整个注入掉了，于是它们**测不到 router 自己那段**。
    /// 而序列的每一步真正流经的是 <c>RunComposerStepAsync</c>，它当时**无条件**把
    /// <c>FullCode</c> 当 GH 脚本解析 —— 因为 composer 的每一步恒为 GhCode。
    /// 结果：第一步是 Operation（没有代码）时整条序列以
    /// <c>RouterFailed: Skill request code is empty</c> 收场，而本机 17 条用例全绿。
    ///
    /// 所以这条必须走**真的** <c>RouterExecutionService</c>：混排的价值全在那段代码里，
    /// 把它注入掉就等于不测。
    /// </summary>
    [Fact]
    public async Task Mixed_steps_survive_the_real_router_seam()
    {
        var host = new FakeHostTransport();
        using var router = new RouterExecutionService(host, new FakeScriptCompiler(), timeouts: TestTimeouts.Fast);
        router.Lifecycle.TryBeginListening();

        var kinds = new List<ExecutionKind>();
        host.Execute = (request, _) =>
        {
            kinds.Add(request.Kind);
            ExecutionReport report = ExecutionReport.Succeeded(request.RunId);
            report.TargetInfo = new SkillRunTargetInfo { DocumentId = Guid.Empty, InstanceId = Guid.Empty };
            return Task.FromResult(report);
        };

        SequenceResult result = await router.SequenceAsync(
            new SequenceCommand
            {
                RunId = Guid.NewGuid(),
                HostInstanceId = Requests.HostInstance,
                AgentId = Requests.Agent,
                OnFailure = SequenceFailurePolicy.Abort,
                Target = new SkillRunTargetSelector { Kind = TargetKind.Rhino },
                Steps = new[]
                {
                    Requests.OperationStep("get_objects"),
                    Requests.CodeStep(),
                    Requests.OperationStep("get_objects"),
                },
                DeadlineUtc = DateTimeOffset.UtcNow.AddMinutes(1),
            },
            CancellationToken.None);

        Assert.True(result.Ok,
            $"the real router seam rejected a mixed sequence: {result.ErrorCode} {result.ErrorDetail}");
        Assert.Equal(3, result.CompletedSteps);
        Assert.Equal(
            new[] { ExecutionKind.Operation, ExecutionKind.CSharpCode, ExecutionKind.Operation },
            kinds);
    }

    /// <summary>
    /// host-integration 9.3 / V3: <c>gh_batch_search_components</c> and <c>gh_batch_get_component_type_info</c> are
    /// retired; the same batch lookup is one <c>Sequence</c> of single lookups through the real router seam. The caller
    /// still makes one call and gets one aggregate with every step's own report in order, so the retirement adds no
    /// round trip.
    /// </summary>
    [Fact]
    public async Task A_batch_component_lookup_is_one_sequence_call_after_the_batch_twins_retired()
    {
        var host = new FakeHostTransport();
        using var router = new RouterExecutionService(host, new FakeScriptCompiler(), timeouts: TestTimeouts.Fast);
        router.Lifecycle.TryBeginListening();

        var dispatched = new List<(string Name, string Parameters)>();
        host.Execute = (request, _) =>
        {
            dispatched.Add((request.OperationName, request.Parameters?.ToString(Newtonsoft.Json.Formatting.None) ?? ""));
            ExecutionReport report = ExecutionReport.Succeeded(request.RunId);
            report.TargetInfo = new SkillRunTargetInfo { DocumentId = Guid.Empty, InstanceId = Guid.Empty };
            return Task.FromResult(report);
        };

        SequenceStep Lookup(string name, string version, string json)
        {
            SequenceStep step = Requests.OperationStep(name, version);
            step.Parameters = JObject.Parse(json);
            return step;
        }

        SequenceResult result = await router.SequenceAsync(
            new SequenceCommand
            {
                RunId = Guid.NewGuid(),
                HostInstanceId = Requests.HostInstance,
                AgentId = Requests.Agent,
                OnFailure = SequenceFailurePolicy.Continue,
                Target = new SkillRunTargetSelector { Kind = TargetKind.Grasshopper },
                Steps = new[]
                {
                    Lookup("gh_search_components", "1.0.0", "{\"Query\":\"loft\"}"),
                    Lookup("gh_search_components", "1.0.0", "{\"Query\":\"divide\",\"Category\":\"Curve\"}"),
                    Lookup("gh_get_component_type_info", "1.1.0", "{\"Name\":\"Number Slider\"}"),
                    Lookup("gh_get_component_type_info", "1.1.0", "{\"Name\":\"Panel\"}"),
                },
                DeadlineUtc = DateTimeOffset.UtcNow.AddMinutes(1),
            },
            CancellationToken.None);

        Assert.True(result.Ok, $"{result.ErrorCode} {result.ErrorDetail}");
        Assert.Equal(4, result.CompletedSteps);
        Assert.Equal(4, result.Reports.Length);
        Assert.Equal(
            new[] { "gh_search_components", "gh_search_components", "gh_get_component_type_info", "gh_get_component_type_info" },
            dispatched.Select(x => x.Name));
        Assert.Equal("{\"Query\":\"divide\",\"Category\":\"Curve\"}", dispatched[1].Parameters);
        Assert.Equal("{\"Name\":\"Panel\"}", dispatched[3].Parameters);
    }

    /// <summary>
    /// 真机 run b718a8f9(2026-09-23):云端把提交前世代 1 盖到每一步上,
    /// 「analyze + create_layer×N」在第二个 create_layer 处以
    /// <c>Target is at generation 2, request expected 1</c> 中止,文档里只剩半截图层。
    /// 这里的假宿主按真宿主的规则办事:mutating 步精确比对世代并在成功后推进。
    /// </summary>
    [Fact]
    public async Task Mutating_steps_chain_the_generation_each_step_reports()
    {
        long generation = 1;
        var seen = new List<long>();
        Task<ExecutionReport> Host(SkillRunRequest request, CancellationToken _)
        {
            seen.Add(request.ExpectedGeneration);
            bool mutating = request.OperationName != "analyze_objects";
            ExecutionReport report;
            if (mutating && request.ExpectedGeneration != generation)
            {
                report = ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed, SkillErrorCodes.TargetGenerationMismatch,
                    $"Target is at generation {generation}, request expected {request.ExpectedGeneration}.");
            }
            else
            {
                if (mutating) generation++;
                report = ExecutionReport.Succeeded(request.RunId);
            }
            report.TargetInfo = new SkillRunTargetInfo
            {
                DocumentId = Guid.Empty, InstanceId = Guid.Empty, TargetGeneration = generation,
            };
            return Task.FromResult(report);
        }

        var steps = new[] { "analyze_objects", "create_layer", "create_layer", "create_layer" }
            .Select(name => { var step = Requests.OperationStep(name); step.ExpectedGeneration = 1; return step; })
            .ToArray();
        SequenceResult result = await Run(Command(steps), Host);

        Assert.True(result.Ok, $"{result.ErrorCode} {result.ErrorDetail}");
        Assert.Equal(4, result.CompletedSteps);
        Assert.Equal(new long[] { 1, 1, 2, 3 }, seen);
    }

    [Fact]
    public async Task A_foreign_write_between_steps_still_fails_the_generation_check()
    {
        long generation = 1;
        Task<ExecutionReport> Host(SkillRunRequest request, CancellationToken _)
        {
            ExecutionReport report;
            if (request.ExpectedGeneration != generation)
            {
                report = ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed, SkillErrorCodes.TargetGenerationMismatch, "mismatch");
            }
            else
            {
                generation++;
                report = ExecutionReport.Succeeded(request.RunId);
            }
            report.TargetInfo = new SkillRunTargetInfo
            {
                DocumentId = Guid.Empty, InstanceId = Guid.Empty, TargetGeneration = generation,
            };
            // 本步回报之后、下一步之前,序列之外的写入者又推进了一次。
            generation++;
            return Task.FromResult(report);
        }

        var steps = new[] { "create_layer", "create_layer" }
            .Select(name => { var step = Requests.OperationStep(name); step.ExpectedGeneration = 1; return step; })
            .ToArray();
        SequenceResult result = await Run(Command(steps), Host);

        Assert.False(result.Ok);
        Assert.Equal(1, result.FailedStepIndex);
        Assert.Equal(SkillErrorCodes.TargetGenerationMismatch, result.ErrorCode);
    }

    // —— helpers ——

    static Task<SequenceResult> Run(
        SequenceCommand command, Func<SkillRunRequest, CancellationToken, Task<ExecutionReport>> execute) =>
        new SequenceRuntime(execute).RunAsync(command, CancellationToken.None);

    static SequenceCommand Command(params SequenceStep[] steps) =>
        Command(SequenceFailurePolicy.Abort, steps);

    static SequenceCommand Command(SequenceFailurePolicy onFailure, params SequenceStep[] steps) =>
        new SequenceCommand
        {
            RunId = Guid.NewGuid(),
            HostInstanceId = Guid.NewGuid(),
            AgentId = "test-agent",
            ConversationId = "test-conversation",
            OnFailure = onFailure,
            Steps = steps,
            DeadlineUtc = DateTimeOffset.UtcNow.AddMinutes(1),
        };

    static ExecutionReport SucceededWithTarget(Guid runId)
    {
        ExecutionReport report = ExecutionReport.Succeeded(runId);
        report.TargetInfo = new SkillRunTargetInfo { DocumentId = Guid.Empty, InstanceId = Guid.Empty };
        return report;
    }

    static ExecutionReport ReportWithTarget(Guid documentId, Guid instanceId)
    {
        ExecutionReport report = ExecutionReport.Succeeded(Guid.NewGuid());
        report.TargetInfo = new SkillRunTargetInfo { DocumentId = documentId, InstanceId = instanceId };
        return report;
    }
}
