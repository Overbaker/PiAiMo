// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Diagnostics;
using System.Reflection;
using AiMo.Common.Session;
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Router.Core.Abstractions;
using AiMo.Router.Core.Composer;
using AiMo.Router.Core.Sequence;
using AiMo.Router.Core.Runs;
using AiMo.Compile.CodeScripts;
using AiMo.Compile;
using AiMo.Compile.Mode;
using AiMo.Compile.Scripts;

namespace AiMo.Router.Core
{
    /// <summary>
    /// Router 的编排核心:校验 → 解析 → 受理 → 建会话 → 握手 → 编译 → 执行 → 唯一终态。
    ///
    /// 顺序是契约的一部分:①<see cref="ExecutionKind.Operation"/> 与语法错误都在**接触宿主之前**判掉,
    /// 于是失败的请求不会占住目标 lease;②编译要用真正在跑的宿主给出的引用集,故必须在握手之后。
    ///
    /// **与传输无关**:这里出现的每一个类型要么是契约,要么是 <see cref="IHostTransport"/> 抽象。
    /// 将来加 MCP 只是多写一个第一跳适配器,本文件一行不改。
    /// </summary>
    public sealed class RouterExecutionService : IAiMoRouter, IDisposable
    {
        readonly RouterTimeouts timeouts;
        readonly IHostTransport transport;
        readonly IScriptCompiler compiler;
        readonly RouterRunRegistry registry;
        readonly RouterLifecycle lifecycle;
        readonly CancellationTokenSource stopping = new();
        readonly Func<DateTimeOffset> clock;
        readonly ComposerRuntime composer;
        readonly SequenceRuntime sequence;
        readonly DateTimeOffset startedUtc;
        readonly ILocalOperationLane localLane;

        public RouterExecutionService(
            IHostTransport transport,
            IScriptCompiler compiler,
            RouterRunRegistry? registry = null,
            RouterLifecycle? lifecycle = null,
            Func<DateTimeOffset>? clock = null,
            RouterTimeouts? timeouts = null,
            ILocalOperationLane? localLane = null)
        {
            this.transport = transport ?? throw new ArgumentNullException(nameof(transport));
            this.compiler = compiler ?? throw new ArgumentNullException(nameof(compiler));
            // 默认不受理任何本地请求:既有构造调用与既有测试因而行为逐字不变。
            this.localLane = localLane ?? NoLocalOperationLane.Instance;
            this.registry = registry ?? new RouterRunRegistry();
            this.lifecycle = lifecycle ?? new RouterLifecycle();
            this.clock = clock ?? (() => DateTimeOffset.UtcNow);
            this.timeouts = timeouts ?? RouterTimeouts.Default;
            startedUtc = this.clock();
            composer = new ComposerRuntime(RunComposerStepAsync);
            // 与 composer 共用同一条执行缝:序列的每一步也必须经 router 自己的执行路径,
            // 否则它的产物不归回收器管、目标锁也不受并发上限约束。
            sequence = new SequenceRuntime(RunComposerStepAsync);
        }

        public RouterLifecycle Lifecycle => lifecycle;

        /// <summary>发现面与分派取自**同一个** lane,因此不可能出现「公布了但调不通」。</summary>
        public CapabilityCatalog DescribeCapabilities() => localLane.Describe();

        /// <summary>
        /// host-integration 12.1: ask the named instance's endpoint for one lane's catalog. The endpoint is chosen by the
        /// lane (both endpoints of one process share the registry, but only the Grasshopper endpoint exists when the Rhino
        /// side is busy loading, and vice versa); never a guessed instance.
        /// </summary>
        public async Task<LaneDescription> DescribeLaneAsync(Guid hostInstanceId, string lane, CancellationToken cancellationToken)
        {
            if (hostInstanceId == Guid.Empty)
                return LaneDescription.Failed(SkillErrorCodes.HostInstanceNotFound, "HostInstanceId is required; call ListInstances first.");
            if (lane != AiMo.Common.Router.HostLaneNames.Rhino && lane != AiMo.Common.Router.HostLaneNames.Grasshopper)
                return LaneDescription.Failed(SkillErrorCodes.InvalidRequest, $"Unknown lane '{lane}'.");
            var endpoint = new HostEndpoint(
                lane == AiMo.Common.Router.HostLaneNames.Grasshopper ? ControlTarget.Grasshopper : ControlTarget.Rhino, hostInstanceId);
            // Connect and exchange are bounded by the second-hop client itself (secondHopConnect / secondHopExchange).
            try
            {
                return await transport.DescribeLaneAsync(endpoint, lane, cancellationToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                return LaneDescription.Failed(SkillErrorCodes.HostUnresponsive, "The host did not describe the lane in time.");
            }
        }

        public RouterRunRegistry Registry => registry;

        /// <summary>router 关停信号。**不含客户端断连** —— 断一条客户端管道不取消已受理的 run。</summary>
        public CancellationToken Stopping => stopping.Token;

        public Task<ExecutionReport> ExecuteAsync(SkillRunRequest request, CancellationToken routerStopping)
        {
            if (request == null) throw new ArgumentNullException(nameof(request));

            if (!ValidateRequest(request, out ExecutionReport? rejected))
            {
                return Task.FromResult(rejected!);
            }

            // 非本地请求必须自己指名宿主。**排在解析与受理之前**:
            // 放在后面的话,一个没写宿主的代码请求会先拿到 CompileFailed 或 RouterBusy,
            // 而真正的毛病是它没说要发给谁;更糟的是它会占掉一个 RunId 的受理记录,
            // 于是调用方补上宿主 id 用同一个 RunId 重试时撞上 digest 不匹配。
            //
            // 这一条**曾在派发器里**,于是它先于分类生效,把每一个无寻址请求
            // (包括 router 自己就能执行、压根不需要宿主的那一族)一律拒在门外。
            // 判据必须排在分类之后,而分类要读本地目录 —— 派发器不持有目录,这一层持有。
            //
            // 不替调用方挑一个实例,哪怕当时只有一个在线:"挑一个"正是要消除的那个随机落点。
            if (!localLane.Handles(request)
                && request.HostInstanceId == Guid.Empty
                && string.IsNullOrEmpty(request.TargetRef))
            {
                return Task.FromResult(Fault(request, ExecutionStatus.Failed,
                    SkillErrorCodes.HostInstanceNotFound,
                    "HostInstanceId is required; call ListInstances first."));
            }

            ScriptSource? source = null;
            if (request.Kind != ExecutionKind.Operation)
            {
                ScriptComplileMode compileMode = request.Target.Kind == TargetKind.Grasshopper
                    ? ScriptComplileMode.GrasshopperScript
                    : ScriptComplileMode.RhinoScript;
                try
                {
                    source = SkillCodeParser.Parse(
                        request.FullCode, compileMode, request.Author, request.Description, request.Question, request.LangInCN);
                }
                catch (Exception ex)
                {
                    // 语法层面的拒绝:此时**一次宿主都没碰过**。
                    return Task.FromResult(Fault(request, ExecutionStatus.Failed, SkillErrorCodes.CompileFailed, ex.Message));
                }
            }

            return AdmitAndRunAsync(request, source, routerStopping);
        }

        async Task<ExecutionReport> AdmitAndRunAsync(
            SkillRunRequest request, ScriptSource? source, CancellationToken routerStopping)
        {
            if (!lifecycle.AcceptsRequests)
            {
                return Fault(request, ExecutionStatus.Failed, SkillErrorCodes.RouterStopping, lifecycle.State.ToString());
            }

            using var linked = CancellationTokenSource.CreateLinkedTokenSource(stopping.Token, routerStopping);
            RouterAdmission admission = registry.TryAdmit(
                request.RunId, RouterRequestDigest.Of(request), linked.Token, out RouterRunEntry? entry);

            switch (admission)
            {
                case RouterAdmission.Busy:
                    return Fault(request, ExecutionStatus.Failed, SkillErrorCodes.RouterBusy,
                        $"{registry.MaxActiveRuns} runs already in flight.");

                case RouterAdmission.DigestMismatch:
                    return Fault(request, ExecutionStatus.Failed, SkillErrorCodes.InvalidRequest,
                        $"RunId {request.RunId} was already used for a different request.");

                case RouterAdmission.Duplicate:
                    // 重试。既有那次仍在跑就等它,已终态就把同一份报告再给一遍 —— 不重跑。
                    return entry!.Report ?? await entry.Completion.ConfigureAwait(false);
            }

            entry!.ApplyDeadline(request.DeadlineUtc, clock());
            string establishedTargetHandle = "";
            try
            {
                ExecutionReport report;
                try
                {
                    report = await RunOnceAsync(
                        request, source, entry.Token, handle => establishedTargetHandle = handle).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    // 超时与取消收敛为两个明确终态,不混成通用失败。
                    bool timedOut = request.DeadlineUtc != default && clock() >= request.DeadlineUtc;
                    report = Fault(request,
                        timedOut ? ExecutionStatus.TimedOut : ExecutionStatus.Cancelled,
                        timedOut ? SkillErrorCodes.ExecutionTimedOut : SkillErrorCodes.ExecutionCancelled,
                        "");
                }
                catch (Exception ex)
                {
                    HostFault fault = HostFaultTranslator.ForSessionSetup(ex);
                    report = Fault(request, fault.Status, fault.Code, fault.Detail);
                }

                StampTargetHandle(report, establishedTargetHandle);

                // 取消、宿主完成、超时、传输失败竞争同一个闸门。落败方不发布第二份报告。
                entry.TryComplete(report, clock());
                return entry.Report!;
            }
            finally
            {
                // **无论如何都要收尾**。这条 run 的重投者可能正 await 在 entry.Completion 上;
                // 只要有任何一条路径能不发布终态就返回,那个等待者就永远等下去 ——
                // 而它等的是一次早已结束的运行。兜底码写 RouterFailed:走到这里说明失败在 router 自己身上。
                ExecutionReport fallback = Fault(
                    request, ExecutionStatus.Failed, SkillErrorCodes.RouterFailed,
                    "Run ended without publishing a terminal report.");
                StampTargetHandle(fallback, establishedTargetHandle);
                entry.TryComplete(fallback, clock());
                registry.Retire(entry);
            }
        }

        /// <summary>
        /// composer 的每一步走这里 —— 与顶层 <see cref="ExecuteAsync"/> 共用同一条执行路径,
        /// 但**不再过一次受理**:一次 apply 是三步,各占一个活跃名额会让 apply 自己把并发上限吃满。
        /// </summary>
        async Task<ExecutionReport> RunComposerStepAsync(SkillRunRequest request, CancellationToken cancellationToken)
        {
            if (!ValidateRequest(request, out ExecutionReport? rejected))
            {
                return rejected!;
            }
            // 🔴 这里曾**无条件**把 FullCode 当 GH 脚本解析 —— 因为 composer 的每一步恒为 GhCode。
            // 序列泛化之后那条假设不再成立:一步 Operation 没有代码(于是「code is empty」),
            // 一步 Rhino C# 也不该按 GH 模式编译。判据与 ExecuteAsync 那条主路径逐字一致,
            // 两处分头写就是下一次「一边能跑一边不能」的来源。
            ScriptSource? source = null;
            if (request.Kind != ExecutionKind.Operation)
            {
                ScriptComplileMode compileMode = request.Target.Kind == TargetKind.Grasshopper
                    ? ScriptComplileMode.GrasshopperScript
                    : ScriptComplileMode.RhinoScript;
                try
                {
                    source = SkillCodeParser.Parse(
                        request.FullCode, compileMode,
                        request.Author, request.Description, request.Question, request.LangInCN);
                }
                catch (Exception ex)
                {
                    // 语法层面的拒绝:此时**一次宿主都没碰过**。
                    return Fault(request, ExecutionStatus.Failed, SkillErrorCodes.CompileFailed, ex.Message);
                }
            }
            string establishedTargetHandle = "";
            try
            {
                ExecutionReport report = await RunOnceAsync(
                    request, source, cancellationToken, handle => establishedTargetHandle = handle).ConfigureAwait(false);
                StampTargetHandle(report, establishedTargetHandle);
                return report;
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (Exception ex)
            {
                HostFault fault = HostFaultTranslator.ForSessionSetup(ex);
                ExecutionReport report = Fault(request, fault.Status, fault.Code, fault.Detail);
                StampTargetHandle(report, establishedTargetHandle);
                return report;
            }
        }

        async Task<ExecutionReport> RunOnceAsync(
            SkillRunRequest request,
            ScriptSource? source,
            CancellationToken cancellationToken,
            Action<string> sessionEstablished)
        {
            // **本地 lane 先于一切寻址**。它不取目标、不建会话,于是既不需要 handle 也不需要端点;
            // 放到解析之后就等于让一个没有宿主的请求先去挑一个不存在的宿主。
            //
            // 仍然走在 AdmitAndRunAsync 里面 —— 受理、RunId 去重、截止时间、CancelRun/GetRun
            // 与终态保留对它一视同仁。它是一条 lane,不是一条旁路。
            if (localLane.Handles(request))
            {
                return await localLane.ExecuteAsync(request, cancellationToken).ConfigureAwait(false);
            }

            // 目标实例**解析一次**,此后取消与探活都复用它 —— 分头各解析一次,
            // 取消就可能发到另一个进程去。
            TargetHandle? requestedHandle = RequestedHandle(request);
            HostEndpoint endpoint = EndpointFor(request, requestedHandle);

            IHostControlSession controlSession = await transport
                .BeginSessionAsync(SessionRequestFor(request, endpoint, requestedHandle), cancellationToken)
                .ConfigureAwait(false);

            SkillRunTargetInfo? targetInfo = controlSession.ResolvedTarget;
            // BeginSessionAsync 成功就是 stamping 的结构边界：控制会话此刻已可 resume，执行管道还没连。
            // 必须先发布 handle 再进入第二阶段，才能覆盖“控制成功、执行连接失败”的窗口。
            bool sessionHandleOk = TryTargetHandleFor(
                request, controlSession.ControlSessionId, targetInfo, requestedHandle,
                out string sessionHandle, out ExecutionReport? sessionRejected);
            // 先 stamp 再判死：resume 漂移时控制会话已经建立且可 resume，那份报告仍须带 handle。
            sessionEstablished(sessionHandle);
            if (!sessionHandleOk) return sessionRejected!;
            if (targetInfo == null)
            {
                return Fault(request, ExecutionStatus.Failed, SkillErrorCodes.TargetInfoMissing,
                    "Host returned no target metadata.");
            }

            await using IHostExecutionSession session = await controlSession
                .ConnectExecutionAsync(cancellationToken).ConfigureAwait(false);

            HostDescriptor host = await session.HandshakeAsync(cancellationToken).ConfigureAwait(false);
            targetInfo = host.Target ?? targetInfo;
            bool handshakeHandleOk = TryTargetHandleFor(
                request, controlSession.ControlSessionId, targetInfo, requestedHandle,
                out string handshakeHandle, out ExecutionReport? handshakeRejected);
            sessionEstablished(handshakeHandle);
            if (!handshakeHandleOk) return handshakeRejected!;

            // operation lane:router 保持 operation 无关 —— 不编译、不解析参数,原样转发信封。
            // 参数的类型化与校验全在插件侧的 OperationCatalog 完成。
            if (request.Kind == ExecutionKind.Operation)
            {
                ExecutionReport operationReport = await ExecuteOnHostAsync(
                    session, endpoint, BuildOperationRequest(request, targetInfo), null, cancellationToken)
                    .ConfigureAwait(false);
                Decorate(operationReport, request, targetInfo);
                return operationReport;
            }

            // 宿主专属状态随调用走,不落进程静态 —— 否则并发请求会互相覆盖引用集与宿主版本。
            var compilationContext = new CompilationContext(
                host.Version, host.AssemblyPaths, request.LangInCN,
                host.CoreAssemblyPaths.IsDefaultOrEmpty ? null : host.CoreAssemblyPaths,
                host.Runtime);

            // 跨代且宿主没上报核心引用集 ⇒ **失败,不猜**。
            // 编译方是 .NET 8 的 Router:拿自己的底座给 net48 宿主编,会编出装不上的 DLL,
            // 而症状出现在装载期、错因指向别处。宁可在这里以稳定码失败。
            if (compilationContext.CoreReferenceSource == CoreReferenceSource.CompilerProcessFallback
                && host.Runtime == HostRuntimeFlavor.NetFramework48)
            {
                return Fault(request, ExecutionStatus.Failed, SkillErrorCodes.HostReferenceSetUnavailable,
                    "The .NET Framework host did not report its core reference set; "
                    + "compiling against the router's own .NET 8 core would produce an assembly it cannot load.");
            }

            source!.Attributes.RhinoVersion = compilationContext.HostVersion;

            var compileTimer = Stopwatch.StartNew();
            // A code package compiles its entry script plus each support file as its own syntax tree.
            ICompilerScript script = request.SupportFiles is { Length: > 0 }
                ? new CodePackageScript(source!, request.SupportFiles)
                : source!;
            using CompilationLease compiled = await compiler
                .CompileAsync(script, compilationContext, cancellationToken).ConfigureAwait(false);
            compileTimer.Stop();
            if (!compiled.Succeeded)
            {
                bool ghInRhino = request.Target.Kind == TargetKind.Rhino
                    && GhLaneDiagnostic.IsMissingGhTypeInDiagnostics(compiled.Diagnostics);
                ExecutionReport failure = Fault(request, ExecutionStatus.Failed,
                    ghInRhino ? GhLaneDiagnostic.Code : SkillErrorCodes.CompileFailed,
                    ghInRhino ? GhLaneDiagnostic.Message + " " + compiled.Diagnostics : compiled.Diagnostics);
                failure.CompileDiagnostics = SplitDiagnostics(compiled.Diagnostics);
                failure.Timings.CompileMs = compileTimer.Elapsed.TotalMilliseconds;
                return failure;
            }

            var runTimer = Stopwatch.StartNew();
            ExecutionReport report = await ExecuteOnHostAsync(
                session, endpoint,
                BuildExecutionRequest(request, targetInfo, compiled.Result, source),
                compiled, cancellationToken).ConfigureAwait(false);
            runTimer.Stop();

            // 回落**不得静默**:走到这里说明宿主没上报核心引用集,而它与编译方同代(否则上面已失败)。
            // 同代下产物可用,但「用的是谁的底座」必须留在报告里 —— 否则一旦将来同代假设不成立,
            // 现场没有任何线索指向这里。
            if (compilationContext.CoreReferenceSource == CoreReferenceSource.CompilerProcessFallback)
            {
                report.Warnings = report.Warnings
                    .Append("Host did not report its core reference set; compiled against the router's own "
                        + $"runtime core (host runtime: {host.Runtime}).")
                    .ToArray();
            }

            report.CompileSucceeded = true;
            Decorate(report, request, targetInfo);
            report.Timings.CompileMs = compileTimer.Elapsed.TotalMilliseconds;
            report.Timings.RunMs ??= runTimer.Elapsed.TotalMilliseconds;
            return report;
        }

        /// <summary>
        /// 在宿主上执行,并把取消真正**贯通到宿主**。
        ///
        /// 关键在于不把令牌直接交给会话读:那样取消只是把本地的读中断掉,宿主毫不知情,
        /// 继续跑到底并改动用户的文档 —— 取消于是成了一句谎话。
        /// 正确做法是在另一条连接上发第二跳 <c>CancelRun</c>,再给宿主一段排空时间自己给终态。
        /// </summary>
        async Task<ExecutionReport> ExecuteOnHostAsync(
            IHostExecutionSession session,
            HostEndpoint endpoint,
            ExecutionRequest request,
            CompilationLease? lease,
            CancellationToken cancellationToken)
        {
            var prints = new BoundedPrintSink();
            Task<ExecutionReport>? hostRun = null;

            try
            {
                // 这一行必须在 try 里:传输实现完全可以**同步**抛(管道已 dispose、参数校验不过),
                // 而同步抛出会整个绕过下面的宿主故障翻译,最后以一个与宿主无关的通用码收场。
                hostRun = session.ExecuteAsync(request, prints.Add, CancellationToken.None);
                ExecutionReport report = await hostRun.WaitAsync(cancellationToken).ConfigureAwait(false);
                report.Prints = prints.ToArray();
                return report;
            }
            catch (OperationCanceledException)
            {
                // 取消投递和宿主排空从此刻共用一个绝对预算。投递可重试,但不能挡住读取宿主终态。
                using var drain = new CancellationTokenSource(timeouts.DrainAfterCancel);
                Task cancelDelivery = SendSecondHopCancelAsync(endpoint, request.RunId, hostRun, drain.Token);
                try
                {
                    if (hostRun != null)
                    {
                        Task completed = await Task
                            .WhenAny(hostRun, Task.Delay(Timeout.InfiniteTimeSpan, drain.Token))
                            .ConfigureAwait(false);
                        if (completed == hostRun && hostRun.IsCompletedSuccessfully)
                        {
                            // 宿主自己给出了终态(通常就是 Cancelled)—— 那份比 router 编的更真实。
                            ExecutionReport report = hostRun.Result;
                            report.Prints = prints.ToArray();
                            return report;
                        }

                        // 排空超时:放弃这条会话。产物进隔离期而非立即回收 ——
                        // 此刻**无从知道宿主是否已经装载了那个 DLL**,立即删会在装载完的瞬间抽掉它的文件。
                        Forget(hostRun);
                    }
                }
                finally
                {
                    // 宿主完成或预算耗尽都停止正在投递的取消以及下一次退避。
                    drain.Cancel();
                    Forget(cancelDelivery);
                }
                lease?.Quarantine();

                // 宿主既没自己给终态、也没在排空期内认领取消 —— 到这里「活儿慢」与「宿主砖了」还是同形的。
                // 事后探一次控制端点把它们分开,与会话断开那条路用的是同一个手段(ForBrokenSession)。
                // 端点应答 ⇒ 不改写,原样抛给外层去判 TimedOut / Cancelled。
                HostFault? abandoned = HostFaultTranslator.ForAbandonedRun(
                    await ProbeAsync(endpoint).ConfigureAwait(false));
                if (abandoned.HasValue)
                {
                    ExecutionReport unreachable = ExecutionReport.Fault(
                        request.RunId, abandoned.Value.Status, abandoned.Value.Code, abandoned.Value.Detail);
                    unreachable.Prints = prints.ToArray();
                    return unreachable;
                }
                throw;
            }
            catch (Exception ex)
            {
                HostReachability reachability = await ProbeAsync(endpoint).ConfigureAwait(false);
                HostFault fault = HostFaultTranslator.ForBrokenSession(reachability, ex);
                lease?.Quarantine();

                ExecutionReport report = ExecutionReport.Fault(request.RunId, fault.Status, fault.Code, fault.Detail);
                report.Prints = prints.ToArray();
                return report;
            }
        }

        async Task SendSecondHopCancelAsync(
            HostEndpoint endpoint, Guid runId, Task? hostRun, CancellationToken drainToken)
        {
            // drainToken 独立于已被取消的 run 令牌;每次连接还受 SecondHopCancel 上限约束。
            int retryDelayMs = 25;
            try
            {
                while (!drainToken.IsCancellationRequested && hostRun?.IsCompleted != true)
                {
                    using var timeout = CancellationTokenSource.CreateLinkedTokenSource(drainToken);
                    timeout.CancelAfter(timeouts.SecondHopCancel);
                    Task<CancelRunOutcome> attempt = transport.CancelRunAsync(endpoint, runId, timeout.Token);
                    CancelRunOutcome outcome;
                    try
                    {
                        // 传输即使不响应令牌,也不能把取消 worker 留到预算之外。
                        outcome = await attempt.WaitAsync(timeout.Token).ConfigureAwait(false);
                    }
                    finally
                    {
                        Forget(attempt);
                    }

                    if (outcome != CancelRunOutcome.NotFound || hostRun?.IsCompleted == true) return;

                    // 独立连接可能超车宿主注册。退避有上限,所有重试仍消费最初的 drain 预算。
                    await Task.Delay(retryDelayMs, drainToken).ConfigureAwait(false);
                    retryDelayMs = Math.Min(retryDelayMs * 2, 250);
                }
            }
            catch (Exception)
            {
                // 宿主收不到取消,是"取消没能贯通",不是"这次执行失败"。终态另有出处,这里不改写它。
            }
        }

        async Task<HostReachability> ProbeAsync(HostEndpoint endpoint)
        {
            using var timeout = new CancellationTokenSource(timeouts.SecondHopCancel);
            try
            {
                return await transport.ProbeAsync(endpoint, timeout.Token).ConfigureAwait(false);
            }
            catch (Exception)
            {
                return HostReachability.Absent;
            }
        }

        /// <summary>放弃一个仍在跑的任务时必须显式吃掉它的异常,否则它会以未观察异常的形式冒到进程级。</summary>
        static void Forget(Task task) =>
            _ = task.ContinueWith(static t => _ = t.Exception, TaskContinuationOptions.OnlyOnFaulted);

        public Task<ComposerResult> ComposeAsync(ComposerCommand command, CancellationToken routerStopping)
        {
            ArgumentNullException.ThrowIfNull(command);

            if (!lifecycle.AcceptsRequests)
            {
                return Task.FromResult(ComposerResult.Failed(SkillErrorCodes.RouterStopping, lifecycle.State.ToString()));
            }
            return ComposeAdmittedAsync(command, routerStopping);
        }

        async Task<ComposerResult> ComposeAdmittedAsync(ComposerCommand command, CancellationToken routerStopping)
        {
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(stopping.Token, routerStopping);
            RouterAdmission admission = registry.TryAdmit(
                command.RunId, RouterRequestDigest.Of(command), linked.Token, out RouterRunEntry? entry);

            switch (admission)
            {
                case RouterAdmission.Busy:
                    return ComposerResult.Failed(SkillErrorCodes.RouterBusy,
                        $"{registry.MaxActiveRuns} runs already in flight.");
                case RouterAdmission.DigestMismatch:
                    return ComposerResult.Failed(SkillErrorCodes.InvalidRequest,
                        $"RunId {command.RunId} was already used for a different request.");
                case RouterAdmission.Duplicate:
                    // 重投:把**原样的** composer 结果还回去 —— scaffold 的产出就是那段生成的代码,
                    // 只回一份报告等于"没重跑,也没给你要的东西"。
                    ExecutionReport existing = entry!.Report ?? await entry.Completion.ConfigureAwait(false);
                    return entry.ComposerResult ?? new ComposerResult
                    {
                        Ok = existing.Success,
                        ErrorCode = existing.ErrorCode,
                        ErrorDetail = existing.ErrorDetail,
                        Report = existing,
                    };
            }

            entry!.ApplyDeadline(command.DeadlineUtc, clock());
            try
            {
                ComposerResult result;
                try
                {
                    result = await composer.RunAsync(command, entry.Token).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    result = ComposerResult.Failed(SkillErrorCodes.ExecutionCancelled, "");
                }

                // composer 的终态也要落进注册表:断线重连后 GetRun 才取得到它。
                // 报告的 RunId 必须是 **compose 的** RunId,不是某一步的 —— 调用方问的是那个。
                entry.TryComplete(TerminalFor(command.RunId, result), clock(), result);
                return result;
            }
            finally
            {
                // 与 Execute 同理:任何一条不发布终态就返回的路径,都会让重投者永远等下去。
                entry.TryComplete(
                    ExecutionReport.Fault(command.RunId, ExecutionStatus.Failed, SkillErrorCodes.RouterFailed,
                        "Compose ended without publishing a terminal report."),
                    clock());
                registry.Retire(entry);
            }
        }

        public Task<SequenceResult> SequenceAsync(SequenceCommand command, CancellationToken routerStopping)
        {
            ArgumentNullException.ThrowIfNull(command);

            if (!lifecycle.AcceptsRequests)
            {
                return Task.FromResult(SequenceResult.Failed(SkillErrorCodes.RouterStopping, lifecycle.State.ToString()));
            }
            return SequenceAdmittedAsync(command, routerStopping);
        }

        async Task<SequenceResult> SequenceAdmittedAsync(SequenceCommand command, CancellationToken routerStopping)
        {
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(stopping.Token, routerStopping);
            RouterAdmission admission = registry.TryAdmit(
                command.RunId, RouterRequestDigest.Of(command), linked.Token, out RouterRunEntry? entry);

            switch (admission)
            {
                case RouterAdmission.Busy:
                    return SequenceResult.Failed(SkillErrorCodes.RouterBusy,
                        $"{registry.MaxActiveRuns} runs already in flight.");
                case RouterAdmission.DigestMismatch:
                    return SequenceResult.Failed(SkillErrorCodes.InvalidRequest,
                        $"RunId {command.RunId} was already used for a different request.");
                case RouterAdmission.Duplicate:
                    // 重投:序列的产出是**那一串逐步报告**,只回一份终态等于「没重跑,也没给你要的东西」。
                    ExecutionReport existing = entry!.Report ?? await entry.Completion.ConfigureAwait(false);
                    return entry.SequenceResult ?? new SequenceResult
                    {
                        Ok = existing.Success,
                        ErrorCode = existing.ErrorCode,
                        ErrorDetail = existing.ErrorDetail,
                    };
            }

            entry!.ApplyDeadline(command.DeadlineUtc, clock());
            try
            {
                SequenceResult result;
                try
                {
                    result = await sequence.RunAsync(command, entry.Token).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    result = SequenceResult.Failed(SkillErrorCodes.ExecutionCancelled, "");
                }

                // 终态的 RunId 必须是**序列的** RunId,不是某一步的 —— 调用方问的是那个。
                entry.TryComplete(TerminalFor(command.RunId, result), clock(), sequenceResult: result);
                return result;
            }
            finally
            {
                entry.TryComplete(
                    ExecutionReport.Fault(command.RunId, ExecutionStatus.Failed, SkillErrorCodes.RouterFailed,
                        "Sequence ended without publishing a terminal report."),
                    clock());
                registry.Retire(entry);
            }
        }

        static ExecutionReport TerminalFor(Guid runId, SequenceResult result)
        {
            if (result.Ok) return ExecutionReport.Succeeded(runId);

            return ExecutionReport.Fault(runId, ExecutionStatus.Failed,
                result.ErrorCode.Length > 0 ? result.ErrorCode : SkillErrorCodes.RouterFailed, result.ErrorDetail);
        }

        static ExecutionReport TerminalFor(Guid runId, ComposerResult result)
        {
            if (result.Ok) return ExecutionReport.Succeeded(runId);

            return ExecutionReport.Fault(runId, ExecutionStatus.Failed,
                result.ErrorCode.Length > 0 ? result.ErrorCode : SkillErrorCodes.RouterFailed, result.ErrorDetail);
        }

        public RouterRunModel? GetRun(Guid runId) => registry.Find(runId)?.ToModel();

        public CancelRunOutcome CancelRun(Guid runId)
        {
            RouterRunEntry? entry = registry.Find(runId);
            if (entry == null) return CancelRunOutcome.NotFound;
            if (entry.IsTerminal) return CancelRunOutcome.AlreadyTerminal;

            entry.Cancel();
            return CancelRunOutcome.Accepted;
        }

        public RouterHealth GetStatus() => new(
            lifecycle.State,
            registry.ActiveCount,
            registry.MaxActiveRuns,
            registry.TerminalCount,
            startedUtc,
            RouterVersion);

        /// <summary>
        /// 本 router 程序集自己的版本。
        ///
        /// **仅供诊断**:回答「我在跟哪个二进制说话」,便于对日志、报缺陷。
        /// 兼容性**不该**按它判 —— 那要看协议版本(<c>v=2</c>)与已发布的 wire spec;
        /// 二进制版本里常带 git SHA 之类的后缀,拿它做能力探测会让协议演进变得极脆。
        ///
        /// **刻意不用 <c>AiMoWindows.Version.version</c>**:那是个签入仓库、由构建脚本重写的常量,
        /// 而那段脚本在真机上是坏的 —— 它当前的值是 <c>" 1:05:35.59"</c>,一段时钟残片。
        /// 一个长得像版本号的残片比没有版本号更糟:它足以让人拿去做判断。
        /// 程序集版本由构建系统产出,永远是良构的,且真正标识这个二进制。
        /// </summary>
        static string RouterVersion { get; } = VersionOf(
            // **入口程序集优先**:诊断要回答的是「跑着的那个 router 是哪个版本」。
            // 拿本类型所在的程序集只会拿到 AiMo.Router.Core.dll —— 核心与可执行程序完全可以
            // 各走各的版本号,那样报出来的就是另一个二进制的身份。
            Assembly.GetEntryAssembly() ?? typeof(RouterExecutionService).Assembly);

        static string VersionOf(Assembly assembly) =>
            assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
            ?? assembly.GetName().Version?.ToString()
            ?? "unknown";

        /// <summary>拒新连接 → 排空在飞 run → 退出。排空**不是**取消:已受理的 run 有权跑完。</summary>
        public async Task ShutdownAsync(TimeSpan drainTimeout)
        {
            lifecycle.TryBeginShutdown();

            RouterRunEntry[] inFlight = registry.ActiveRuns();
            if (inFlight.Length > 0)
            {
                Task drained = Task.WhenAll(inFlight.Select(entry => entry.Completion));
                await Task.WhenAny(drained, Task.Delay(drainTimeout, CancellationToken.None)).ConfigureAwait(false);
            }

            stopping.Cancel();
            lifecycle.TryTerminate();
        }

        bool ValidateRequest(SkillRunRequest request, out ExecutionReport? rejected)
        {
            rejected = null;

            if (request.SchemaVersion != ControlSchema.SkillRunV2)
            {
                rejected = ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed,
                    SkillErrorCodes.InvalidRequest, $"Unsupported schema version '{request.SchemaVersion}'.");
                return false;
            }
            if (!ExecutionKindPolicy.IsEnabled(request.Kind, out string kindError))
            {
                rejected = ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed, kindError, request.Kind.ToString());
                return false;
            }
            if (request.Target == null)
            {
                // JSON 里显式的 "target": null 能通过反序列化。不挡住它,下面第一次解引用就 NRE。
                rejected = ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed,
                    SkillErrorCodes.InvalidRequest, "Request carries no target selector.");
                return false;
            }
            if (!string.IsNullOrEmpty(request.TargetRef))
            {
                if (!TargetHandle.TryParse(request.TargetRef, out TargetHandle handle))
                {
                    rejected = Fault(request, ExecutionStatus.Failed,
                        SkillErrorCodes.InvalidTargetHandle, "TargetRef is not a canonical target handle.");
                    return false;
                }
                // handle 与选择器同时出现就必须完全一致。**不定义优先级规则** —— 挑一个就等于
                // 让另一个被无声忽略,而调用方无从知道自己指的目标已经被换掉了。
                if (!TargetHandlePolicy.AgreesWith(handle, request.Target, request.HostInstanceId, out string mismatch))
                {
                    rejected = Fault(request, ExecutionStatus.Failed, SkillErrorCodes.InvalidTargetHandle, mismatch);
                    return false;
                }
            }
            // 重试的两半必须同时出现。只带答案没有 continuation，或者反过来，都是一次
            // 自相矛盾的请求 —— 放它过去，宿主要么找不到该消费哪次提问，要么拿着一个
            // 指向别处的 continuation 空跑一遍。
            bool hasContinuation = request.ContinuationOfRunId != Guid.Empty;
            bool hasAnswers = request.InputResponses != null;
            if (hasContinuation != hasAnswers)
            {
                rejected = Fault(request, ExecutionStatus.Failed, SkillErrorCodes.InvalidRequest,
                    hasContinuation
                        ? "ContinuationOfRunId was given without InputResponses."
                        : "InputResponses were given without ContinuationOfRunId.");
                return false;
            }
            if (hasContinuation && request.ContinuationOfRunId == request.RunId)
            {
                // 续作自己 = 沿用旧 RunId 重发。规范要求换一个新的，原来那个永远保持终态。
                rejected = Fault(request, ExecutionStatus.Failed, SkillErrorCodes.InvalidRequest,
                    "A retry carrying answers must use a new RunId.");
                return false;
            }
            if (hasAnswers && request.InputResponses!.InputRequestId == Guid.Empty)
            {
                rejected = Fault(request, ExecutionStatus.Failed, SkillErrorCodes.InvalidRequest,
                    "InputResponses must name the InputRequestId they answer.");
                return false;
            }
            if (request.DeadlineUtc != default && request.DeadlineUtc <= clock())
            {
                // 已过期的请求不该开始:跑完再超时等于白占一次目标 lease,还要用户多等一轮。
                rejected = Fault(request, ExecutionStatus.TimedOut,
                    SkillErrorCodes.RequestExpired, request.DeadlineUtc.ToString("o"));
                return false;
            }
            if (!RequestShapePolicy.IsWellFormed(
                    request.Kind, request.OperationName, request.OperationVersion,
                    request.Parameters != null, request.FullCode, out string shapeReason))
            {
                rejected = Fault(request, ExecutionStatus.Failed, SkillErrorCodes.InvalidRequest, shapeReason);
                return false;
            }
            // Multi-file packages exist only on the Rhino CSharpCode lane: a GH script component persists its
            // template blocks alone (GhScriptPackage), so support files would silently vanish on rebuild there.
            if (request.SupportFiles != null && request.Kind != ExecutionKind.CSharpCode)
            {
                rejected = Fault(request, ExecutionStatus.Failed, SkillErrorCodes.InvalidRequest,
                    "SupportFiles are accepted only on the CSharpCode lane.");
                return false;
            }
            // KeepInputs is an operation-envelope field (host-integration 9.2): code has no input objects to keep.
            if (request.KeepInputs != null && request.Kind != ExecutionKind.Operation)
            {
                rejected = Fault(request, ExecutionStatus.Failed, SkillErrorCodes.InvalidRequest,
                    "KeepInputs is accepted only on the Operation lane.");
                return false;
            }
            // 空 AgentId 在这里就判死,**而不是等到宿主跳过写绑定**。这条必须留在 ValidateRequest 里:
            // 它早于 BeginSessionAsync,因此被拒的请求不会铸造 ControlSessionId、不会建会话、
            // 也就不会留下一个盖了 handle 却永远 resume 不了的终态报告。
            if (!RequestShapePolicy.HasSessionIdentity(request.AgentId, out string identityReason))
            {
                rejected = Fault(request, ExecutionStatus.Failed, SkillErrorCodes.InvalidRequest, identityReason);
                return false;
            }
            // 属于另一族的选择器字段会被 SessionRequestFor 静默丢掉(缺陷 11.2)。挡在这里,
            // 调用方才知道自己指定的目标根本没被采纳 —— 否则它会以为自己指了目标,而执行落在别处。
            if (!RequestShapePolicy.SelectorMatchesKind(
                    request.Target.Kind, request.Target.DocumentId, request.Target.InstanceId,
                    out string selectorReason))
            {
                rejected = Fault(request, ExecutionStatus.Failed, SkillErrorCodes.InvalidRequest, selectorReason);
                return false;
            }
            return true;
        }

        static HostSessionRequest SessionRequestFor(
            SkillRunRequest request, HostEndpoint endpoint, TargetHandle? targetHandle) =>
            new(endpoint,
                request.Target.InstanceId,
                request.Target.Kind == TargetKind.Grasshopper ? request.Target.DocumentId : request.Target.RhinoDocumentId,
                request.Target.DocumentName,
                // GH 会话的 Rhino 目标文档要**单独**带下去(缺陷 14.4):上面那个字段按 kind 二选一,
                // 装得下画布就装不下宿主文档。不传的话 GH 侧只能回落 ActiveDoc,
                // 于是调用方指定的 Rhino 目标被静默丢弃。Rhino 会话不用它(它的选择器就是上面那个)。
                request.Target.Kind == TargetKind.Grasshopper ? request.Target.RhinoDocumentId : Guid.Empty,
                request.RunId,
                request.AgentId,
                request.ConversationId,
                ScopeFor(request),
                targetHandle);

        /// <summary>
        /// 请求 → 具体实例端点。首次调用取显式完整实例身份；resume 取 handle 的 kind 与短身份。
        /// 两条路径都**绝不替调用方挑一个**,哪怕当时只有一个实例在线。
        /// </summary>
        static HostEndpoint EndpointFor(SkillRunRequest request, TargetHandle? targetHandle)
        {
            if (targetHandle is TargetHandle handle)
            {
                ControlTarget target = handle.Kind == TargetKind.Grasshopper
                    ? ControlTarget.Grasshopper
                    : ControlTarget.Rhino;
                return HostEndpoint.FromShort(target, handle.Host);
            }
            return new HostEndpoint(
                request.Target.Kind == TargetKind.Grasshopper ? ControlTarget.Grasshopper : ControlTarget.Rhino,
                request.HostInstanceId);
        }

        static TargetHandle? RequestedHandle(SkillRunRequest request) =>
            string.IsNullOrEmpty(request.TargetRef) ? null : TargetHandle.Parse(request.TargetRef);

        static void Decorate(ExecutionReport report, SkillRunRequest request, SkillRunTargetInfo targetInfo)
        {
            // 世代由执行侧写入,身份由会话给出 —— 整个赋回去会把世代抹成 0(见 WithGeneration)。
            report.TargetInfo = targetInfo.WithGeneration(report.TargetInfo?.TargetGeneration ?? 0);
            report.ConversationId = request.ConversationId;
            report.WindowShown = false;
        }

        /// <summary>
        /// 算出本次该 stamp 的 handle,顺带把两道 handle 级校验跑掉。
        ///
        /// **无论成败都尽力 out 出 handle**:resume 漂移时控制会话是**真的已经建立**且可 resume 的,
        /// 那份报告仍必须带上 handle —— 4.5 立下的 SHALL 不因这次判死而失效。
        /// 调用方因此要先 stamp 再看 <paramref name="rejected"/>。
        /// 形状对齐同文件的 <c>ValidateRequest</c>:bool + out 现成报告,调用点不必自己拼 Fault。
        /// </summary>
        static bool TryTargetHandleFor(
            SkillRunRequest request,
            ControlSessionId controlSessionId,
            SkillRunTargetInfo? targetInfo,
            TargetHandle? requestedHandle,
            out string targetHandle,
            out ExecutionReport? rejected)
        {
            rejected = null;
            targetHandle = "";

            // 身份族先对上。kind 取自本次实际连接所依据的那一个（resume 时是 handle 的，见 EndpointFor），
            // 而 d/t 取自宿主元数据；两者不同族时 Rhino 分支只能把组件段丢掉 ——
            // 拼出的 handle 规范却指错，而那种错误极难在事后追查。
            //
            // 这一关排在 resume 的早返回**之前**：宿主回一份自相矛盾的元数据本身就是协议违规，
            // 与这一跳拼不拼 handle 无关。放在早返回之后，规则就只在首次建会话时生效了。
            TargetKind kind = requestedHandle?.Kind ?? request.Target.Kind;
            if (targetInfo != null && !TargetHandlePolicy.DescribesKind(kind, targetInfo, out string violation))
            {
                rejected = Fault(request, ExecutionStatus.Failed, SkillErrorCodes.HostProtocolViolation, violation);
                return false;
            }

            // Resume 继续使用调用方那一份规范 handle。它的 h/s 是本次连接与恢复所依据的身份，
            // 而它与选择器的一致性已在受理时判过。
            if (requestedHandle is TargetHandle handle)
            {
                targetHandle = handle.Format();

                // **失效规则最后一档（task 4.20）：resume 成功但活体元数据与 handle 不符 → TargetChanged。**
                // 这里是唯一做得了这道校验的地方 —— resume 的控制帧只带会话 id 与 agent id，
                // handle 的 d/t 段不过线，宿主看不见它们；而 Router 手里两样都有。
                if (targetInfo != null
                    && (!TargetHandlePolicy.MatchesLiveSession(handle, controlSessionId, out string drift)
                        || !TargetHandlePolicy.MatchesLiveTarget(handle, targetInfo, out drift)))
                {
                    rejected = Fault(request, ExecutionStatus.Failed, SkillErrorCodes.TargetChanged, drift);
                    return false;
                }
                return true;
            }

            Guid documentId = kind == TargetKind.Grasshopper
                ? targetInfo?.DocumentId ?? Guid.Empty
                : targetInfo?.RhinoDocumentId ?? Guid.Empty;
            Guid componentId = kind == TargetKind.Grasshopper
                ? targetInfo?.InstanceId ?? Guid.Empty
                : Guid.Empty;

            targetHandle = TargetHandle.Create(
                kind, request.HostInstanceId, documentId, componentId, controlSessionId).Format();
            return true;
        }

        static void StampTargetHandle(ExecutionReport report, string targetHandle)
        {
            // 空串表示会话根本没建成。绝不拿 h=-/s=- 凑一个“看起来有值”的伪 handle；
            // 那种串既过不了严格解析，也无法 resume，只会把会话前故障伪装成可恢复状态。
            if (!string.IsNullOrEmpty(targetHandle)) report.TargetHandle = targetHandle;
        }

        static ExecutionRequest BuildOperationRequest(SkillRunRequest request, SkillRunTargetInfo targetInfo) =>
            new()
            {
                RunId = request.RunId,
                ConversationId = request.ConversationId,
                Kind = ExecutionKind.Operation,
                // operation 的 scope 必须与**建会话时**用的那个一致 —— 否则会话按一种层级建起来,
                // 执行又按另一种层级去匹配 descriptor,结果是 OperationTargetMismatch。
                Scope = OperationScopeFor(request),
                OperationName = request.OperationName,
                OperationVersion = request.OperationVersion,
                Parameters = request.Parameters,
                Target = SelectorFor(request, targetInfo),
                ExpectedGeneration = request.ExpectedGeneration,
                // Envelope field, passed through unchanged; null stays omitted on the second hop too.
                KeepInputs = request.KeepInputs,
                // 重试身份必须过第二跳:摘要认下这次重试之后,真正要消费答案的是宿主。
                // 不传就等于 router 受理了一次带答案的运行，而宿主收到的是一份空答案。
                ContinuationOfRunId = request.ContinuationOfRunId,
                InputResponses = request.InputResponses,
                UndoPolicy = request.UndoPolicy,
                GroundingMode = request.GroundingMode,
                DeadlineUtc = request.DeadlineUtc,
                LangInCN = request.LangInCN,
            };

        static ExecutionRequest BuildExecutionRequest(
            SkillRunRequest request, SkillRunTargetInfo targetInfo, CompiledResult compiled, ScriptSource source) =>
            new()
            {
                RunId = request.RunId,
                ConversationId = request.ConversationId,
                Kind = request.Kind,
                Scope = ScopeFor(request),
                // 目标由建会话解析后回传,router 原样带回 —— 执行侧据此校验漂移,不自行另选。
                Target = SelectorFor(request, targetInfo),
                AssemblyPath = compiled.DllPath,
                ExternalAssemblyPaths = source.ReferenceFiles,
                // 调用方给了世代就用调用方的 —— 它表达的是「我是针对那一版目标生成的代码」。
                // 用会话回传的世代覆盖掉它,等于把乐观并发检查抹平成永远通过。
                ExpectedGeneration = request.ExpectedGeneration != 0
                    ? request.ExpectedGeneration
                    : targetInfo.TargetGeneration,
                UndoPolicy = request.UndoPolicy,
                GroundingMode = request.GroundingMode,
                DeadlineUtc = request.DeadlineUtc,
                LangInCN = request.LangInCN,
            };

        static SkillRunTargetSelector SelectorFor(SkillRunRequest request, SkillRunTargetInfo targetInfo) =>
            new()
            {
                Kind = request.Target.Kind,
                RhinoDocumentId = targetInfo.RhinoDocumentId,
                DocumentId = targetInfo.DocumentId,
                InstanceId = targetInfo.InstanceId,
                DocumentName = targetInfo.DocumentName,
                ComponentName = targetInfo.ComponentName,
            };

        /// <summary>
        /// 调用方给了非默认 scope 就用它;没给就按 lane 取默认 ——
        /// GH 代码 lane 必须是 GhComponent(脚本得装在组件上),Rhino 一律 RhinoDocument。
        /// </summary>
        static TargetScope ScopeFor(SkillRunRequest request) =>
            request.Kind == ExecutionKind.Operation
                ? OperationScopeFor(request)
                : request.Target.Kind == TargetKind.Grasshopper
                    ? TargetScope.GhComponent
                    : TargetScope.RhinoDocument;

        /// <summary>调用方显式给了就用它(宿主级操作靠这条);没给就按目标类型取文档级。</summary>
        static TargetScope OperationScopeFor(SkillRunRequest request)
        {
            if (request.Scope != TargetScope.RhinoDocument) return request.Scope;
            return request.Target.Kind == TargetKind.Grasshopper
                ? TargetScope.GhDocument
                : TargetScope.RhinoDocument;
        }

        static ExecutionReport Fault(SkillRunRequest request, ExecutionStatus status, string code, string detail)
        {
            ExecutionReport report = ExecutionReport.Fault(request.RunId, status, code, detail);
            report.ConversationId = request.ConversationId;
            return report;
        }

        static string[] SplitDiagnostics(string text) =>
            text.Split(new[] { "\r\n", "\n" }, StringSplitOptions.RemoveEmptyEntries);

        int disposed;

        /// <summary>**幂等** —— 正常关停会经过两条路径(显式收尾 + 作用域退出),第二次不该炸。</summary>
        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;

            stopping.Dispose();
            registry.Dispose();
        }
    }
}
