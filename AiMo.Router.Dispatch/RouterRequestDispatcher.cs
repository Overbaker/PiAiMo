// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Router;
using AiMo.Common.Transport;
using AiMo.Router.Core.Abstractions;
using AiMo.Router.Core.Composer;
using AiMo.Router.Core.Sequence;
using AiMo.Router.Core.Runs;

namespace AiMo.Router.Dispatch
{
    /// <summary>
    /// 把第一跳的帧翻译成 <see cref="IAiMoRouter"/> 调用,再把结果翻译回帧。
    ///
    /// **不含任何管道代码**,故整条动词路由、约束校验与错误码映射都能在无宿主的机器上被真正测到 ——
    /// 而这些恰恰是最容易长歪、又最难在真机上复现的部分。
    /// </summary>
    public sealed class RouterRequestDispatcher
    {
        readonly IAiMoRouter router;
        readonly IHostDiscovery discovery;
        readonly Func<DateTimeOffset> clock;

        public RouterRequestDispatcher(
            IAiMoRouter router, IHostDiscovery discovery, Func<DateTimeOffset>? clock = null)
        {
            this.router = router ?? throw new ArgumentNullException(nameof(router));
            this.discovery = discovery ?? throw new ArgumentNullException(nameof(discovery));
            this.clock = clock ?? (() => DateTimeOffset.UtcNow);
        }

        /// <summary>畸形帧:连 RequestId 都读不出来,故以空 RequestId 回一个 Error。</summary>
        public static RouterResponseFrame Malformed(string detail) =>
            RouterControlPipeProtocol.Error(Guid.Empty, SkillErrorCodes.InvalidRequest, detail);

        public Task<RouterResponseFrame> DispatchAsync(RouterRequestFrame frame, CancellationToken cancellationToken)
        {
            ArgumentNullException.ThrowIfNull(frame);

            if (RouterControlPipeProtocol.IsHostOnlyVerb(frame.Verb))
            {
                // 客户端在试图直连宿主要一条会话管道。这与"拼错了动词"是两件事,必须分开报。
                return Task.FromResult(RouterControlPipeProtocol.Error(
                    frame.RequestId, ControlPipeProtocol.StatusUnauthorizedClient,
                    $"Verb '{frame.Verb}' is host-facing and not reachable through the router."));
            }
            if (!RouterControlPipeProtocol.IsKnownVerb(frame.Verb))
            {
                return Task.FromResult(RouterControlPipeProtocol.Error(
                    frame.RequestId, ControlPipeProtocol.StatusUnknownRequest, frame.Verb ?? ""));
            }
            if (IsPayloadlessVerb(frame.Verb) && ExtraPayloadOf(frame) is string extra)
            {
                // 三个无载荷动词**一起**拒多余载荷(sweep 12.3)。静默忽略会让一个把 Execute 错贴成
                // Status 的调用方拿到一份"成功"的状态帧,而它以为自己提交了一次运行。
                // MissingMemberHandling.Error 拦不住这里:RunId / Execute / Compose / Sequence 都是帧的合法成员。
                // 旧客户端不发载荷(RunId 为全零 Guid、载荷为 null),行为逐字不变。
                return Task.FromResult(RouterControlPipeProtocol.Error(
                    frame.RequestId, SkillErrorCodes.InvalidRequest,
                    $"Verb '{frame.Verb}' takes no payload; unexpected '{extra}'."));
            }

            return frame.Verb switch
            {
                RouterControlPipeProtocol.ExecuteVerb => ExecuteAsync(frame, cancellationToken),
                RouterControlPipeProtocol.ComposeVerb => ComposeAsync(frame, cancellationToken),
                RouterControlPipeProtocol.SequenceVerb => SequenceAsync(frame, cancellationToken),
                RouterControlPipeProtocol.GetRunVerb => Task.FromResult(GetRun(frame)),
                RouterControlPipeProtocol.CancelRunVerb => Task.FromResult(CancelRun(frame)),
                RouterControlPipeProtocol.ListInstancesVerb => ListInstancesAsync(frame, cancellationToken),
                RouterControlPipeProtocol.DescribeCapabilitiesVerb => Task.FromResult(
                    RouterControlPipeProtocol.Capabilities(frame.RequestId, router.DescribeCapabilities())),
                RouterControlPipeProtocol.DescribeLaneVerb => DescribeLaneAsync(frame, cancellationToken),
                _ => Task.FromResult(RouterControlPipeProtocol.Status(frame.RequestId, StatusOf(router.GetStatus()))),
            };
        }

        static bool IsPayloadlessVerb(string verb) =>
            verb == RouterControlPipeProtocol.StatusVerb
            || verb == RouterControlPipeProtocol.ListInstancesVerb
            || verb == RouterControlPipeProtocol.DescribeCapabilitiesVerb;

        /// <summary>第一个多余的载荷字段名(按帧字段顺序),无则 null。全零 RunId 视为缺省 —— 各客户端都这样发。</summary>
        static string? ExtraPayloadOf(RouterRequestFrame frame) =>
            frame.RunId != Guid.Empty ? "runId"
            : frame.Execute != null ? "execute"
            : frame.Compose != null ? "compose"
            : frame.Sequence != null ? "sequence"
            : frame.DescribeLane != null ? "describeLane"
            : null;

        /// <summary>
        /// host-integration 12.1: forward to the named instance's lane. Only the describeLane payload is accepted; any
        /// other payload on this verb is refused like a payloadless verb's extra payload.
        /// </summary>
        async Task<RouterResponseFrame> DescribeLaneAsync(RouterRequestFrame frame, CancellationToken cancellationToken)
        {
            RouterDescribeLaneRequest? request = frame.DescribeLane;
            if (request == null || frame.RunId != Guid.Empty || frame.Execute != null || frame.Compose != null || frame.Sequence != null)
            {
                return RouterControlPipeProtocol.Error(frame.RequestId, SkillErrorCodes.InvalidRequest,
                    "DescribeLane takes exactly one describeLane payload { hostInstanceId, lane }.");
            }
            AiMo.Router.Core.Abstractions.LaneDescription described =
                await router.DescribeLaneAsync(request.HostInstanceId, request.Lane ?? "", cancellationToken).ConfigureAwait(false);
            return described.Catalog != null
                ? RouterControlPipeProtocol.Capabilities(frame.RequestId, described.Catalog)
                : RouterControlPipeProtocol.Error(frame.RequestId, described.Code, described.Detail);
        }

        async Task<RouterResponseFrame> ExecuteAsync(RouterRequestFrame frame, CancellationToken cancellationToken)
        {
            SkillRunRequest? run = frame.Execute?.Run;
            if (!RouterControlPipeProtocol.ValidateExecute(run, clock(), out string code, out string detail))
            {
                return RouterControlPipeProtocol.Error(frame.RequestId, code, detail);
            }

            // 「必须指名宿主」这一条**不在这里判**了。它曾经在这里,而那让每一个无寻址请求
            // 都在派发器就被拒掉 —— 包括 router 自己就能执行、压根不需要宿主的那一族。
            //
            // 判据下移到 RouterExecutionService:只有那一层持有本地目录,能先分类再决定要不要寻址。
            // 放在这里就得让派发器也认识操作名,而那意味着 router 里出现**第二份**会漂移的清单。
            //
            // 可观察的变化恰好一处:缺寻址的**非**本地请求,从一个 Error 帧变成一份失败的终态报告。
            // 错误码与文案不变(仍是 HostInstanceNotFound),且已写进 wire-spec.v3.json 由守卫锁死。
            ExecutionReport report = await router.ExecuteAsync(run!, cancellationToken).ConfigureAwait(false);
            return RouterControlPipeProtocol.Result(frame.RequestId, report);
        }

        async Task<RouterResponseFrame> ListInstancesAsync(
            RouterRequestFrame frame, CancellationToken cancellationToken)
        {
            try
            {
                IReadOnlyList<HostInstanceDescriptor> instances =
                    await discovery.ListInstancesAsync(cancellationToken).ConfigureAwait(false);
                return RouterControlPipeProtocol.Instances(frame.RequestId, instances.ToList());
            }
            catch (Exception error) when (error is System.IO.IOException || error is UnauthorizedAccessException)
            {
                return RouterControlPipeProtocol.Error(frame.RequestId, "HostDiscoveryUnavailable",
                    "Host discovery could not be completed; no host absence can be inferred. Retry discovery.");
            }
        }

        async Task<RouterResponseFrame> ComposeAsync(RouterRequestFrame frame, CancellationToken cancellationToken)
        {
            RouterComposeRequest? compose = frame.Compose;
            if (!RouterControlPipeProtocol.ValidateCompose(compose, clock(), out string code, out string detail))
            {
                return RouterControlPipeProtocol.Error(frame.RequestId, code, detail);
            }
            if (compose!.HostInstanceId == Guid.Empty)
            {
                return RouterControlPipeProtocol.Error(
                    frame.RequestId, SkillErrorCodes.HostInstanceNotFound,
                    "HostInstanceId is required; call ListInstances first.");
            }
            if (!Enum.TryParse(compose.Action, ignoreCase: false, out ComposerAction action))
            {
                return RouterControlPipeProtocol.Error(frame.RequestId, SkillErrorCodes.InvalidRequest,
                    $"Unknown composer action '{compose.Action}'.");
            }

            ComposerResult result = await router.ComposeAsync(new ComposerCommand
            {
                RunId = compose.RunId,
                HostInstanceId = compose.HostInstanceId,
                AgentId = compose.AgentId,
                ConversationId = compose.ConversationId,
                Action = action,
                Spec = compose.Spec,
                OutputPath = compose.OutputPath,
                Target = compose.Target,
                DeadlineUtc = compose.DeadlineUtc,
                LangInCN = compose.LangInCN,
            }, cancellationToken).ConfigureAwait(false);

            return result.Ok
                ? RouterControlPipeProtocol.Result(frame.RequestId, ComposerOf(result))
                : RouterControlPipeProtocol.Error(frame.RequestId, result.ErrorCode, result.ErrorDetail);
        }

        async Task<RouterResponseFrame> SequenceAsync(RouterRequestFrame frame, CancellationToken cancellationToken)
        {
            RouterSequenceRequest? sequence = frame.Sequence;
            if (!RouterControlPipeProtocol.ValidateSequence(sequence, clock(), out string code, out string detail))
            {
                return RouterControlPipeProtocol.Error(frame.RequestId, code, detail);
            }
            if (sequence!.HostInstanceId == Guid.Empty)
            {
                return RouterControlPipeProtocol.Error(
                    frame.RequestId, SkillErrorCodes.HostInstanceNotFound,
                    "HostInstanceId is required; call ListInstances first.");
            }
            // 枚举以字符串解析且**区分大小写** —— 与 composer 的 Action 同一条规则:
            // 宽松解析会让 "abort" 与 "Abort" 变成同一个东西,而线上契约是逐字的。
            if (!Enum.TryParse(sequence.OnFailure, ignoreCase: false, out SequenceFailurePolicy onFailure))
            {
                return RouterControlPipeProtocol.Error(frame.RequestId, SkillErrorCodes.InvalidRequest,
                    $"Unknown sequence failure policy '{sequence.OnFailure}'.");
            }

            var steps = new SequenceStep[sequence.Steps.Length];
            for (int i = 0; i < steps.Length; i++)
            {
                RouterSequenceStep wire = sequence.Steps[i];
                if (!Enum.TryParse(wire.Kind, ignoreCase: false, out ExecutionKind kind))
                {
                    return RouterControlPipeProtocol.Error(frame.RequestId, SkillErrorCodes.InvalidRequest,
                        $"Step {i}: unknown execution kind '{wire.Kind}'.");
                }
                if (wire.KeepInputs != null && kind != ExecutionKind.Operation)
                {
                    return RouterControlPipeProtocol.Error(frame.RequestId, SkillErrorCodes.InvalidRequest,
                        $"Step {i}: KeepInputs is accepted only on Operation steps.");
                }
                steps[i] = new SequenceStep
                {
                    Kind = kind,
                    OperationName = wire.OperationName,
                    OperationVersion = wire.OperationVersion,
                    Parameters = wire.Parameters,
                    FullCode = wire.FullCode,
                    ExpectedGeneration = wire.ExpectedGeneration,
                    KeepInputs = wire.KeepInputs,
                    Description = wire.Description,
                };
            }

            SequenceResult result = await router.SequenceAsync(new SequenceCommand
            {
                RunId = sequence.RunId,
                HostInstanceId = sequence.HostInstanceId,
                AgentId = sequence.AgentId,
                ConversationId = sequence.ConversationId,
                OnFailure = onFailure,
                Target = sequence.Target,
                Steps = steps,
                DeadlineUtc = sequence.DeadlineUtc,
                LangInCN = sequence.LangInCN,
            }, cancellationToken).ConfigureAwait(false);

            // 失败的序列仍以 Result 回带:调用方要的是**哪一步失败、前面几步做成了什么**,
            // 而 Error 帧只有一个码和一句话,那些逐步报告会整个丢掉。
            return RouterControlPipeProtocol.Result(frame.RequestId, SequenceOf(result));
        }

        static RouterSequenceResult SequenceOf(SequenceResult result) => new()
        {
            Ok = result.Ok,
            CompletedSteps = result.CompletedSteps,
            FailedStepIndex = result.FailedStepIndex,
            ErrorCode = result.ErrorCode,
            ErrorDetail = result.ErrorDetail,
            Reports = result.Reports,
            Target = result.Target,
        };

        RouterResponseFrame GetRun(RouterRequestFrame frame)
        {
            RouterRunModel? run = router.GetRun(frame.RunId);
            return run == null
                ? RouterControlPipeProtocol.Error(frame.RequestId, SkillErrorCodes.RunNotFound, frame.RunId.ToString())
                : RouterControlPipeProtocol.Status(frame.RequestId, run.State.ToString(), SnapshotOf(run));
        }

        RouterResponseFrame CancelRun(RouterRequestFrame frame)
        {
            CancelRunOutcome outcome = router.CancelRun(frame.RunId);
            // 三种结果必须给三个不同的码。把 AlreadyTerminal 并进 CancelAccepted,
            // 调用方就分不出「取消生效了」与「来晚了,结果早就出来了」。
            return outcome switch
            {
                CancelRunOutcome.NotFound => RouterControlPipeProtocol.Error(
                    frame.RequestId, SkillErrorCodes.RunNotFound, frame.RunId.ToString()),
                CancelRunOutcome.AlreadyTerminal => RouterControlPipeProtocol.Status(
                    frame.RequestId, SkillErrorCodes.RunAlreadyTerminal, SnapshotOf(router.GetRun(frame.RunId))),
                _ => RouterControlPipeProtocol.Status(
                    frame.RequestId, SkillErrorCodes.CancelAccepted, SnapshotOf(router.GetRun(frame.RunId))),
            };
        }

        static RouterRunSnapshot? SnapshotOf(RouterRunModel? run) => run == null ? null : new RouterRunSnapshot
        {
            RunId = run.RunId,
            State = run.State.ToString(),
            StartedUtc = run.StartedUtc,
            CompletedUtc = run.CompletedUtc,
            Report = run.Report,
        };

        static RouterStatus StatusOf(RouterHealth health) => new()
        {
            State = health.State.ToString(),
            ActiveRuns = health.ActiveRuns,
            MaxActiveRuns = health.MaxActiveRuns,
            TerminalRuns = health.TerminalRuns,
            StartedUtc = health.StartedUtc,
            Version = health.Version,
            // This build compiles SupportFiles on the CSharpCode lane (AiMo.Compile CodePackageScript), binds the
            // observed-effect fields of EffectSet (aimo-continuation-integrity D4) and passes the Operation envelope
            // field KeepInputs through to the host (host-integration 9.2).
            Features = new List<string> { RouterStatus.CSharpCodePackageFeature, RouterStatus.ObservedEffectsFeature, RouterStatus.OperationKeepInputsFeature, RouterStatus.AuthoritativeHostDiscoveryFeature },
        };

        static RouterComposerResult ComposerOf(ComposerResult result) => new()
        {
            Ok = result.Ok,
            DisplayLabel = result.DisplayLabel,
            OutputPath = result.OutputPath,
            Code = result.Code,
            Report = result.Report,
            WireApplyReport = result.WireApplyReport,
            Target = result.Target,
        };
    }
}
