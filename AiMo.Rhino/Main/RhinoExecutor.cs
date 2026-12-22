// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: Rhino 端脚本执行引擎。实现 v2 IExecutor：串行队列驱动、每 run 方法局部状态、返回不可变 ExecutionReport。
using AiMo.Common.Abstractions;
using AiMoCore;
using AiMo.Rhino.Pipeline;
using AiMo.Rhino.Preview;
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using Rhino;
using Rhino.Commands;
using System;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Core.Preview;
using AiMo.Core.ScriptInstance;

namespace AiMo.Rhino.Main
{
    /// <summary>
    /// Rhino 端脚本执行引擎。实现 v2 <see cref="AiMo.Common.Abstractions.IExecutor"/>:
    /// 由 <see cref="RhinoExecutionQueue"/> 串行调度(并行度恒 =1),每 run 方法局部状态,直接返回不可变 <see cref="ExecutionReport"/>。
    /// 已删除旧可变共享状态(LastExecutionReport / RunCommandError / RunCommandTime)。
    /// **每次执行一个新实例**(task 3.1b/8.2):跨 run 复用的程序集快照与预览器归 <see cref="RhinoScriptHost"/>,
    /// 命令回调也在那里 —— 交互重跑发生在没有任何 run 在飞的时候,需要一个跨 run 存在的宿主。
    /// 线程:程序集加载留在调用(pipe)线程避免阻塞 UI,但**发布/释放回 UI 线程**(与命令回调互斥);
    /// **一切 RhinoDoc 访问(命令上下文、目标文档解析、执行命令)在单个 InvokeAndWait 内的 UI 线程完成**
    /// (RhinoCommon 文档表是 UI 线程亲和的),捕获即执行,无漂移窗口。
    /// </summary>
    class RhinoExecutor : AiMo.Common.Abstractions.IExecutor
    {
        readonly RhinoScriptHost host;
        readonly RhinoRunRegistry runRegistry;

        /// <summary>**每次执行一个新实例**(task 3.1b/8.2):跨 run 复用的程序集与预览器归 <paramref name="host"/> 持有。</summary>
        public RhinoExecutor(RhinoScriptHost host, RhinoRunRegistry runRegistry)
        {
            this.host = host ?? throw new ArgumentNullException(nameof(host));
            this.runRegistry = runRegistry ?? throw new ArgumentNullException(nameof(runRegistry));
        }

        public Task<ExecutionReport> ExecuteAsync(ExecutionRequest request, CancellationToken cancellationToken)
        {
            return Task.FromResult(ExecuteCore(request, cancellationToken));
        }

        ExecutionReport ExecuteCore(ExecutionRequest request, CancellationToken cancellationToken)
        {
            Guid runId = request.RunId;
            RhinoRunSession current = runRegistry.Current;
            // session 为空/异 run(非 SessionHost 路径)时退化为一次性 tracker,使两条路径的状态机语义一致。
            RhinoRunSession session = current != null && current.RunId == runId ? current : null;
            RunStateTracker state = session?.State ?? new RunStateTracker(runId);

            try
            {
                return ExecuteTracked(request, runId, session, state, cancellationToken);
            }
            catch (Exception ex)
            {
                // 兜底:程序集加载/InvokeAndWait/文档访问都可能抛出。没有这层,任务会以异常结束,
                // run 既无终态报告、状态机也停在活动态。
                // 脚本体若已在观测窗口内跑过(之后才抛),它的副作用照样带上;否则保持 null(未知)。
                ExecutionReport failure = ExecutionReport.Fault(runId, ExecutionStatus.Failed, SkillErrorCodes.RuntimeFailed, ex.ToString());
                failure.UndoInfo = session?.Undo;
                failure.Effects = session?.Effects;
                return Finish(state, session, failure);
            }
        }

        ExecutionReport ExecuteTracked(
            ExecutionRequest request, Guid runId, RhinoRunSession session, RunStateTracker state,
            CancellationToken cancellationToken)
        {
            if (cancellationToken.IsCancellationRequested)
            {
                return Finish(state, session, ExecutionReport.Fault(runId, ExecutionStatus.Cancelled, SkillErrorCodes.ExecutionCancelled));
            }

            state.TryAdvance(ExecutionStatus.Validating);

            // 种类准入必须在**编译与取目标之前**:Operation 是阶段4 扩展位,没有可编译的代码,
            // 也不该去抢目标文档(task 1.3b/8.3)。第一道闸在 AiMoWindows 读到 SkillRunRequest 那一刻
            // (那时还没建会话);v2 wire 之后 kind 由调用方端到端携带,这里是同一条规则的第二道闸。
            if (!ExecutionKindPolicy.IsEnabled(request.Kind, out string kindError))
            {
                return Finish(state, session,
                    ExecutionReport.Fault(runId, ExecutionStatus.Failed, kindError, request.Kind.ToString()));
            }

            // operation lane 与 code lane 在此分流。typed 操作没有可编译的程序集,也不经隐藏命令 ——
            // 它在 OperationHost 的咽喉点里完成目标复验、undo、effects、grounding 与唯一终态报告。
            if (request.Kind == ExecutionKind.Operation)
            {
                state.TryAdvanceThrough(ExecutionStatus.Running);
                return Finish(state, session, Operations.RhinoOperations.Execute(request, cancellationToken));
            }

            IDebugPrinter printer = session?.Printer;

            // —— 空路径 = 清空上次加载(在 UI 线程释放,与 LinkSelect 交互重跑串行) ——
            if (string.IsNullOrEmpty(request.AssemblyPath))
            {
                Pipeline.RhinoUiThread.Dispatcher.Invoke(new Action(() =>
                {
                    if (!cancellationToken.IsCancellationRequested) host.ClearAssembly();
                }));
                return Finish(state, session, cancellationToken.IsCancellationRequested
                    ? ExecutionReport.Fault(runId, ExecutionStatus.Cancelled, SkillErrorCodes.ExecutionCancelled)
                    : ExecutionReport.Succeeded(runId));
            }

            // —— 加载已编译程序集(重活留在 pipe 线程不阻塞 UI)——
            // 加载出来的只是**候选**:在真正要执行的前一刻才提交进槽位。提前提交的话,一次中途失败
            // (取消 / 别的命令在跑 / 目标漂移)就会把一个从未跑过的程序集留成"当前",顺带丢掉
            // LinkSelect 正在用的那一份。加载失败同理**不动**槽位 —— 上一份仍然是好的。
            CompiledAssemblyInfo candidate = null;
            CompiledAssemblyInfo loadedAssembly = host.CurrentAssembly;
            if (loadedAssembly == null || loadedAssembly.Path != request.AssemblyPath)
            {
                bool loaded = CompiledAssemblyInfo.TryGetCompiledAssemblyInfo(
                    request.AssemblyPath, request.ExternalAssemblyPaths, out CompiledAssemblyInfo assembly, out string loadError);
                if (!loaded)
                {
                    return Finish(state, session, ExecutionReport.Fault(runId, ExecutionStatus.Failed, SkillErrorCodes.RuntimeFailed,
                        $"{Local.Get("Cannot load assembly at")} {request.AssemblyPath}, {loadError}"));
                }
                candidate = assembly;
            }

            // Rhino 命令一旦进入 UI 线程即不可抢占,故取消只能在进入前的阶段边界生效(不伪装可中断执行)。
            if (cancellationToken.IsCancellationRequested)
            {
                return Finish(state, session, ExecutionReport.Fault(runId, ExecutionStatus.Cancelled, SkillErrorCodes.ExecutionCancelled));
            }

            // —— UI 线程:命令上下文检查 + 目标文档解析(捕获即用)+ 触发命令跑 Main ——
            state.TryAdvanceThrough(ExecutionStatus.Running);
            Stopwatch timer = Stopwatch.StartNew();
            Result commandResult = Result.Failure;
            string faultCode = null;
            string faultDetail = "";
            bool candidateCommitted = false;
            Pipeline.RhinoUiThread.Dispatcher.Invoke(new Action(() =>
            {
                if (cancellationToken.IsCancellationRequested)
                {
                    faultCode = SkillErrorCodes.ExecutionCancelled;
                    return;
                }
                if (Command.InCommand())
                {
                    faultCode = SkillErrorCodes.RuntimeFailed;
                    faultDetail = Local.Get("Cannot run scripts while other command is running");
                    return;
                }

                // 目标必须由请求显式指定并命中。未指定 → TargetInfoMissing;不命中/已漂移 → 解析器给的码。
                // **绝不回落 RhinoDoc.ActiveDoc**:回落会让 AI 生成的代码改到"当时恰好活动"的那个文档上
                // 且不报任何目标选择失败(specs/target-session 明令禁止)。宁可整条 run 明确失败。
                var docSource = new RhinoDocumentSource();
                RhinoDocumentResolution resolution = RhinoDocumentResolver.Capture(request.Target.RhinoDocumentId, docSource);
                if (!resolution.IsResolved)
                {
                    faultCode = resolution.ToErrorCode();
                    faultDetail = request.Target.RhinoDocumentId.ToString();
                    return;
                }

                RhinoDoc targetDoc = docSource.Find(resolution.DocumentId);
                if (targetDoc == null)
                {
                    faultCode = SkillErrorCodes.TargetDocumentNotFound;
                    faultDetail = resolution.DocumentId.ToString();
                    return;
                }

                // 提交候选程序集:到这一刻才确定真的要执行。提交与执行同处一个 UI 调用内,
                // 中间没有别的回调能插进来看到"提交了却没跑"的中间态。
                if (candidate != null)
                {
                    host.PublishAssembly(candidate);
                    candidateCommitted = true;
                }

                // printer 也必须在这里设:它改的是**共享**脚本实例,在 pipe 线程设会把一个正在跑 Main 的
                // 交互重跑的输出改道到本 run 的管道上(甚至改到一个已断开的管道)。
                if (printer != null)
                {
                    host.CurrentAssembly?.ScriptInstance.SetPrinter(printer);
                }

                // 武装:声明「接下来那次命令回调应当来自 targetDoc」。窗口开得尽量窄,命令一返回即关。
                // 没有它,一个在飞的 LinkSelect 交互重跑能抢先认领本 run 的回调(见 RunCommandArming)。
                session?.Arming.Arm(targetDoc.RuntimeSerialNumber);
                try
                {
                    commandResult = RhinoApp.ExecuteCommand(targetDoc, CSharpScriptCommand.Instance.EnglishName);
                }
                finally
                {
                    session?.Arming.Disarm();
                }
            }));
            timer.Stop();

            // 没提交的候选是本 run 私有的,必须释放,否则每次中途失败都泄漏一份已加载程序集。
            if (candidate != null && !candidateCommitted)
            {
                candidate.Dispose();
            }

            if (faultCode != null)
            {
                return Finish(state, session, ExecutionReport.Fault(runId,
                    faultCode == SkillErrorCodes.ExecutionCancelled ? ExecutionStatus.Cancelled : ExecutionStatus.Failed,
                    faultCode, faultDetail));
            }

            var timings = new Timings { RunMs = timer.Elapsed.TotalMilliseconds };
            bool ranOk = commandResult == Result.Success && string.IsNullOrEmpty(session?.Error);
            if (ranOk)
            {
                ExecutionReport report = ExecutionReport.Succeeded(runId);
                report.CompileSucceeded = true;
                report.ResultType = session?.ResultType ?? "null";
                report.ResultText = session?.ResultText ?? "";
                report.Timings = timings;
                report.TargetInfo = new SkillRunTargetInfo { RhinoDocumentId = request.Target.RhinoDocumentId };
                report.UndoInfo = session?.Undo;
                report.Effects = session?.Effects;
                return Finish(state, session, report);
            }

            ExecutionReport fault = ExecutionReport.Fault(runId, ExecutionStatus.Failed, SkillErrorCodes.RuntimeFailed,
                string.IsNullOrEmpty(session?.Error) ? "Script run failed." : session.Error);
            fault.CompileSucceeded = true;
            fault.Timings = timings;
            fault.UndoInfo = session?.Undo;
            fault.Effects = session?.Effects;
            return Finish(state, session, fault);
        }

        /// <summary>
        /// 产出 run 的终态:由状态跟踪器按终态规则补齐主序并抢占。抢占失败说明已有终态先到,
        /// 此时返回**先到者**而非本次报告 —— 保证返回的报告与 <paramref name="state"/> 的状态始终一致。
        /// </summary>
        static ExecutionReport Finish(RunStateTracker state, RhinoRunSession session, ExecutionReport report)
        {
            if (!state.TryCommitTerminal(report.Status))
            {
                return session?.Report ?? report;
            }
            session?.TrySetReport(report);
            return report;
        }

    }
}
