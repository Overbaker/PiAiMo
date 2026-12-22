// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMoCore;
using AiMo.Common.Execution;
using AiMo.Common.Grasshopper;
using AiMo.Common.Targeting;
using AiMo.Common.Threading;
using AiMo.Common.Naming;
using AiMo.Common.Session;
using AiMo.Grasshopper.Component;
using AiMo.Grasshopper.Operations;
using AiMo.Grasshopper.Pipeline;
using AiMo.Grasshopper.PrinterForm;
using GH_IO.Serialization;
using Grasshopper.GUI;
using Grasshopper.GUI.Canvas;
using Grasshopper.Kernel;
using Rhino;
using Rhino.Geometry;
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Core.Preview;
using AiMo.Core.ScriptInstance;

namespace AiMo.Grasshopper.Connector
{
    class ScriptRunner : IDisposable
    {
        /// <summary>请求没带 DeadlineUtc 时的兜底等待。正常路径一律用请求自己的截止时间。</summary>
        const int SkillRunTimeoutMilliseconds = 300000;

        public GHScriptSource CurrentScript { get; private set; } = new GHScriptSource();
        string m_CurrentDllFile = "";
        public string CurrentDllFilePath => m_CurrentDllFile;
        public string DisplayLabel => ComponentDisplayLabelHelper.NormalizeDisplayLabel(CurrentScript.DisplayLabel, "AiMoGH");

        GHAiMoExecutor m_Executor = null;
        PipeServer m_PipeServer = null;
        readonly AiMoComponent owner;
        readonly IUiDispatcher uiDispatcher;
        readonly ScriptDllLoader dllLoader = new ScriptDllLoader();

        readonly object runLock = new object();
        GhRunContext currentRun = null;
        DateTime currentRunStartedUtc;
        long nextGeneration = 0;

        // 解算期状态。expectedSolve* 是「期望解算票据」:仅由通过 generation 校验的自持 UI 工作安置,
        // 由 BeforeSolveInstance 恰好消费一次。用户手动触发或迟到回调引发的解算因无票据而不会完成任何 run。
        readonly object solveLock = new object();
        GhRunContext expectedSolveRun = null;
        long expectedSolveGeneration = 0;
        GhRunContext solvingRun = null;
        long solvingGeneration = 0;
        string solveError = "";
        readonly Stopwatch solveStopwatch = new Stopwatch();

        public PrinterManager Printer { get; } = new PrinterManager();

        public ScriptRunner(AiMoComponent owner)
            : this(owner, GhUiThread.Dispatcher)
        {
        }

        public ScriptRunner(AiMoComponent owner, IUiDispatcher uiDispatcher)
        {
            this.owner = owner;
            this.uiDispatcher = uiDispatcher;
        }

        public void RegisterWithSessionHost(GH_Document document)
        {
            SessionHost.Instance.Register(document, owner, this);
        }

        public void UnregisterFromSessionHost(GH_Document document)
        {
            SessionHost.Instance.Unregister(document, owner.InstanceGuid, this);
        }

        public void ShowAiMoEditWindow()
        {
            if (!RhinoPluginLocator.HasRhinoAiMoInstalled(out string aimoExePath))
            {
                ReportRuntimeError("Cannot find AiMo Editor (AiMo.Editor.exe), Please install AiMo Script Editor for Rhino.");
                return;
            }
            if (m_PipeServer == null || !m_PipeServer.Connected)
            {
                m_PipeServer?.Dispose();
                m_PipeServer = new PipeServer(this);
                m_PipeServer.OpenNewAiMoWindow(aimoExePath);
            }
            else
            {
                Eto.Forms.MessageBox.Show("AiMo Window of this component already started");
            }
        }

        public bool GetNewScriptParamInfo(out ParamInfo[] inputs, out ParamInfo[] outputs)
        {
            if (m_Executor == null)
            {
                outputs = Array.Empty<ParamInfo>();
                inputs = Array.Empty<ParamInfo>();
                return false;
            }

            inputs = m_Executor.Inputs;
            outputs = m_Executor.Outputs;
            return true;
        }

        readonly Pipeline.GhRhinoDocumentSource rhinoDocuments = new Pipeline.GhRhinoDocumentSource();

        /// <summary>会话首次握手时冻住的 Rhino 目标文档 id。Bake 落到它,而不是「当时恰好活动」的那个。</summary>
        Guid sessionRhinoDocumentId;

        /// <summary>本组件当前代表的目标。会话握手与执行校验共用这一处来源,不各自拼一份。</summary>
        public SkillRunTargetInfo CurrentTarget
        {
            get
            {
                GH_Document document = owner.OnPingDocument();
                {
                    // The document association is stable across focus changes but
                    // can be explicitly reassigned. Each session freezes this default;
                    // already accepted requests retain their own RhinoDocumentId.
                    Guid captured = Guid.Empty;
                    GhUiThread.Dispatcher.Invoke(() => captured = rhinoDocuments.CaptureSessionTargetDocument(out _, document));
                    sessionRhinoDocumentId = captured;
                }
                return new SkillRunTargetInfo()
                {
                    RhinoDocumentId = sessionRhinoDocumentId,
                    DocumentId = document != null ? document.DocumentID : Guid.Empty,
                    DocumentName = document != null ? document.DisplayName : "",
                    InstanceId = owner.InstanceGuid,
                    ComponentName = owner.DisplayTag,
                    TargetGeneration = document == null ? 1 : Operations.GhTargetGenerations.Current(document.DocumentID),
                    DisplayTag = owner.DisplayTag,
                };
            }
        }

        /// <summary>
        /// 本次解算要注入脚本实例的 Rhino 文档。解析不到就抛 —— 目标已关闭或已漂移时,
        /// 宁可整条 run 明确失败,也不让 Bake 落到别的文档上。
        /// </summary>
        RhinoDoc RequireTargetRhinoDocument(ExecutionRequest request)
        {
            Guid id = request.Target.RhinoDocumentId != Guid.Empty
                ? request.Target.RhinoDocumentId
                : sessionRhinoDocumentId;
            RhinoDoc document = rhinoDocuments.Find(id);
            if (document == null)
            {
                throw new InvalidOperationException(
                    $"The session's Rhino document ({id}) is no longer open.");
            }
            return document;
        }

        /// <summary>
        /// 把当前脚本落到会话管道对应的包文件,供编辑器打开时读取。写失败直接暴露(块E 失败即停)。
        ///
        /// **空脚本也要写。** 先前这里对空电池直接 return,于是编辑器那侧"电池没有脚本"与
        /// "电池交接了但文件读不出来"退化成同一种情况(都是文件不存在),只能一起落到随机示例。
        /// 写一个各段为空的包,两者才区分得开:前者开空白骨架,后者报交接失败。
        /// </summary>
        public void PublishScriptForEditor(string pipeName)
        {
            GhScriptPackageIO.Write(
                GhScriptPackageIO.GetFileNameFromPipeName(pipeName),
                new GhScriptPackage()
                {
                    Usings = CurrentScript.Usings,
                    Mains = CurrentScript.Mains,
                    Functions = CurrentScript.OtherFuncs,
                    Classes = CurrentScript.OtherClass,
                    ExternalReferences = CurrentScript.ExternalAssembliesPaths,
                    Parameters = CurrentScript.ParamInfos,
                    HasPublicCustomizedClasses = CurrentScript.HasPublicCustomizedClasses,
                    DisplayLabel = CurrentScript.DisplayLabel,
                });
        }

        /// <summary>
        /// 执行一次 skill run,返回该 run 唯一的不可变终态报告。RunId 由请求端到端携带(不再服务端自造)。
        /// 同一组件同时至多一个 run;等待经 <see cref="GhRunContext.Completion"/>(无轮询),
        /// 超时/取消递增 generation 使迟到的解算回调变 no-op。
        /// </summary>
        public ExecutionReport RunSkill(ExecutionRequest request, CancellationToken cancellationToken = default,
            RunTerminationFence terminationFence = null)
        {
            cancellationToken.ThrowIfCancellationRequested();
            // SessionHost owns this fence; direct callers must also observe all scheduled host work.
            bool ownsFence = terminationFence == null;
            terminationFence = terminationFence ?? new RunTerminationFence();
            Guid runId = request.RunId;
            // 与 Rhino lane 同一条规则(单一来源):Operation 既没有可编译的代码,也不该占住目标 ——
            // 在加载程序集与触发解算之前就判掉(task 1.3b/8.3)。
            if (!ExecutionKindPolicy.IsEnabled(request.Kind, out string kindError))
            {
                return ExecutionReport.Fault(runId, ExecutionStatus.Failed, kindError, request.Kind.ToString());
            }

            string candidateDllPath = request.AssemblyPath;
            GHScriptSource candidateScript = LoadScriptPackage(candidateDllPath);
            if (candidateScript == null)
            {
                return ExecutionReport.Fault(runId, ExecutionStatus.Failed, SkillErrorCodes.CompileFailed,
                    $"Cannot read the compiled script package beside {candidateDllPath}.");
            }

            GhRunContext run;
            lock (runLock)
            {
                if (currentRun != null)
                {
                    // 尚未建立 run 上下文,直接产出忙碌终态。
                    // 这里**不排队**:唯一调用方 SessionHost.ExecuteRun 已持有该文档的租约(竞争者在租约队列里
                    // 按到达顺序等待 ≤120 s),且本 run 的 currentRun 在 finally 里先于围栏的 CompleteProducer 清空,
                    // 故经 SessionHost 的请求到不了这里。它是不变量守卫:触发即说明有路径绕过了文档租约。
                    return ExecutionReport.Fault(runId, ExecutionStatus.Failed, SkillErrorCodes.TargetAiMoGHBusy,
                        "AiMoGH component is already running a skill session");
                }
                run = new GhRunContext(runId, ++nextGeneration);
                currentRun = run;
                currentRunStartedUtc = DateTime.UtcNow;
            }

            using (cancellationToken.Register(() => run.Cancel()))
            try
            {
                cancellationToken.ThrowIfCancellationRequested();
                // 在触发解算之前解析目标:漂移/关闭要在这里失败,而不是等脚本 Bake 到一半才发现。
                uiDispatcher.Invoke(() => pendingTargetDocument = RequireTargetRhinoDocument(request));
                return Execute(run, request, candidateDllPath, candidateScript, cancellationToken, terminationFence);
            }
            catch (OperationCanceledException)
            {
                return ExecutionReport.Fault(runId, ExecutionStatus.Cancelled, SkillErrorCodes.ExecutionCancelled);
            }
            catch (Exception ex)
            {
                // 兜底:无论何种意外,RunSkill 恰好产出一个终态报告。
                return Fault(run, SkillErrorCodes.RuntimeFailed, ex.ToString());
            }
            finally
            {
                run.Cancel();
                if (ownsFence) terminationFence.CompleteProducer();
                lock (runLock)
                {
                    if (ReferenceEquals(currentRun, run))
                    {
                        currentRun = null;
                    }
                }
                lock (solveLock)
                {
                    // 票据寿命不超过本 run:避免未兑现的陈旧票据被之后无关的解算消费。
                    if (ReferenceEquals(expectedSolveRun, run))
                    {
                        expectedSolveRun = null;
                    }
                }
            }
        }

        ExecutionReport Execute(GhRunContext run, ExecutionRequest request, string candidateDllPath,
            GHScriptSource candidateScript, CancellationToken cancellationToken, RunTerminationFence terminationFence)
        {
            run.State.TryAdvance(ExecutionStatus.Validating);

            // 加载候选 DLL；成功前不修改 m_CurrentDllFile / CurrentScript / m_Executor（两阶段提交）
            if (!TryLoadDllCandidate(candidateDllPath, candidateScript, out GHAiMoExecutor newExecutor, out string loadDiagnostics))
            {
                return Fault(run, SkillErrorCodes.CompileFailed, loadDiagnostics);
            }
            cancellationToken.ThrowIfCancellationRequested();

            if (!ReferenceEquals(newExecutor, m_Executor))
            {
                m_Executor?.Dispose();
            }
            m_Executor = newExecutor;
            m_CurrentDllFile = candidateDllPath;
            CurrentScript = candidateScript;

            run.State.TryAdvanceThrough(ExecutionStatus.AcquiringTarget);
            if (owner.OnPingDocument() == null)
            {
                return Fault(run, SkillErrorCodes.TargetDocumentNotFound,
                    "AiMoGH component is not attached to a Grasshopper document");
            }

            try
            {
                SubmitSolution(run, terminationFence);
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (Exception ex)
            {
                return Fault(run, SkillErrorCodes.RuntimeFailed, "Cannot expire AiMoGH component.\r\n" + ex);
            }

            ExecutionReport report = WaitForTerminal(run, WaitBudgetMilliseconds(request), cancellationToken);
            if (!string.IsNullOrWhiteSpace(loadDiagnostics))
            {
                // 外部程序集加载的非致命诊断:上报为警告,不静默丢弃。
                report.Warnings = new[] { loadDiagnostics };
            }
            return report;
        }

        /// <summary>
        /// Queue owned UI work on Rhino's next idle event, after the current solution stack unwinds.
        /// The ticket gates the actual NewSolution call: skipping a GH ScheduleSolution callback
        /// would still leave GH free to start its independently scheduled solution after cancellation.
        /// </summary>
        void SubmitSolution(GhRunContext run, RunTerminationFence terminationFence)
        {
            long generation = run.Generation;
            run.State.TryAdvanceThrough(ExecutionStatus.Queued);
            var ticket = new ScheduledWorkTicket(terminationFence);
            EventHandler idleHandler = null;

            void DetachWaiting()
            {
                if (idleHandler != null) RhinoApp.Idle -= idleHandler;
            }

            void ObserveDispatch(Task dispatch)
            {
                _ = dispatch.ContinueWith(failed =>
                {
                    ticket.CancelBeforeStart();
                    run.TryComplete(run.RunId, generation, ExecutionReport.Fault(run.RunId,
                        ExecutionStatus.Failed, SkillErrorCodes.RuntimeFailed, failed.Exception.ToString()));
                }, CancellationToken.None, TaskContinuationOptions.OnlyOnFaulted, TaskScheduler.Default);
            }

            void Queue() => ObserveDispatch(uiDispatcher.InvokeAsync(() =>
            {
                if (run.IsCancellationRequested) { ticket.CancelBeforeStart(); return; }
                RhinoApp.Idle += idleHandler;
            }, CancellationToken.None));

            void TryRun()
            {
                if (run.IsCancellationRequested)
                {
                    ticket.CancelBeforeStart();
                    DetachWaiting();
                    return;
                }
                GH_Document document = owner.OnPingDocument()
                    ?? throw new InvalidOperationException("AiMoGH component is not attached to a Grasshopper document");
                if (!GhSolverStates.CanMutateNow(document))
                {
                    // Keep the idle subscription. In particular, do not recursively post from
                    // SolutionEnd: some UI dispatchers inline callbacks while still in that stack.
                    return;
                }
                DetachWaiting();
                if (!ticket.TryStart()) return;
                Action detachSafetyNet = null;
                try
                {
                    if (!IsCurrentRun(run, generation) || run.IsCancellationRequested) return;
                    GhDocumentActivation.EnableForSolving(document);
                    owner.RebuildIcon();
                    detachSafetyNet = AttachSolutionEndSafetyNet(document, run, generation);
                    lock (solveLock)
                    {
                        expectedSolveRun = run;
                        expectedSolveGeneration = generation;
                    }
                    owner.VariableParameterMaintenance();
                    owner.ExpireSolution(false);
                    // Synchronous: includes downstream components, nested solves and their end handlers.
                    document.NewSolution(expireAllObjects: false);
                }
                finally
                {
                    try { detachSafetyNet?.Invoke(); }
                    finally { ticket.Complete(); }
                }
            }

            idleHandler = (sender, e) =>
            {
                try { TryRun(); }
                catch (Exception ex)
                {
                    DetachWaiting();
                    ticket.CancelBeforeStart();
                    run.TryComplete(run.RunId, generation, ExecutionReport.Fault(run.RunId,
                        ExecutionStatus.Failed, SkillErrorCodes.RuntimeFailed, ex.ToString()));
                }
            };
            CancellationTokenRegistration queuedCancellation = run.Token.Register(() =>
            {
                if (ticket.CancelBeforeStart())
                    ObserveDispatch(uiDispatcher.InvokeAsync(DetachWaiting, CancellationToken.None));
            });
            _ = terminationFence.Completion.ContinueWith(_ => queuedCancellation.Dispose(),
                CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
            try { Queue(); }
            catch { ticket.CancelBeforeStart(); throw; }
        }

        /// <summary>
        /// 完成的**安全网,绑在文档解算事件上**(task 7.2)。
        ///
        /// 正常路径仍由 <see cref="AfterSolveInstance"/> 完成本 run —— 只有那里拿得到脚本返回值与 print。
        /// 但组件若在解算期间被删掉、或画布被清空,那个回调**永远不会来**,run 就一直挂到 deadline,
        /// 客户端只看到一次超时,而真实原因是「锚点没了」。
        /// <c>SolutionEnd</c> 是**文档级**事件:组件没了它照样触发,故用它兜底。
        ///
        /// 两条路径可能同时到达,这是安全的:<c>TryComplete</c> 受 generation 保护且幂等,
        /// 一个 run 只会有一个终态,而正常路径总是先到(组件回调发生在解算之内,SolutionEnd 在其后)。
        /// </summary>
        Action AttachSolutionEndSafetyNet(GH_Document document, GhRunContext run, long generation)
        {
            GH_Document.SolutionEndEventHandler handler = null;
            handler = (sender, e) =>
            {
                // Nested solutions may finish while their parent still has downstream work.
                if (document.SolutionDepth > 1) return;
                try
                {
                    if (run.Completion.IsCompleted || !IsCurrentRun(run, generation)) return;
                    run.TryComplete(run.RunId, generation, BuildReport(
                        run.RunId,
                        "The AiMoGH component did not take part in this solution; it may have been deleted or the canvas cleared.",
                        ScriptReturnValue.None,
                        Printer.GetLinesSnapshot(),
                        TimeSpan.Zero));
                }
                finally
                {
                    document.SolutionEnd -= handler;
                }
            };
            document.SolutionEnd += handler;
            return () => document.SolutionEnd -= handler;
        }

        bool IsCurrentRun(GhRunContext run, long generation)
        {
            lock (runLock)
            {
                return ReferenceEquals(currentRun, run) && run.Generation == generation;
            }
        }

        /// <summary>
        /// 等待预算取自**请求携带的** DeadlineUtc。用固定 5 分钟会造成:客户端早已超时走人,
        /// 而这里还在等,等到的解算照样把几何写进用户文档 —— 一次已经被放弃的运行仍然落了盘。
        /// </summary>
        static int WaitBudgetMilliseconds(ExecutionRequest request)
        {
            if (request.DeadlineUtc == default)
            {
                return SkillRunTimeoutMilliseconds;
            }
            double remaining = (request.DeadlineUtc - DateTimeOffset.UtcNow).TotalMilliseconds;
            return remaining <= 0 ? 0 : (int)Math.Min(remaining, int.MaxValue);
        }

        ExecutionReport WaitForTerminal(GhRunContext run, int waitBudgetMilliseconds, CancellationToken cancellationToken)
        {
            var cancelled = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            int signaled;
            // 两个取消来源:run 自己的令牌(超时/内部)与控制管道 CancelRun 递进来的外部令牌。
            using (run.Token.Register(() => cancelled.TrySetResult(true)))
            using (cancellationToken.Register(() => cancelled.TrySetResult(true)))
            {
                signaled = Task.WaitAny(
                    new Task[] { run.Completion, cancelled.Task },
                    waitBudgetMilliseconds);
            }

            // 先取消:Cancel 与 TryComplete 同锁,返回后不可能再有新的接纳,run.Report 因而稳定。
            // 若解算恰在超时/取消判定之后抢先被接纳,以已接纳的报告为准 —— 一个 run 只能有一个终态。
            run.Cancel();
            ExecutionReport accepted = run.Report;
            if (accepted != null)
            {
                return accepted;
            }
            ExecutionStatus terminal = signaled == 1 ? ExecutionStatus.Cancelled : ExecutionStatus.TimedOut;
            run.State.TryAdvance(terminal);
            return terminal == ExecutionStatus.Cancelled
                ? ExecutionReport.Fault(run.RunId, ExecutionStatus.Cancelled,
                    SkillErrorCodes.ExecutionCancelled, "AiMoGH skill run was cancelled")
                : ExecutionReport.Fault(run.RunId, ExecutionStatus.TimedOut,
                    SkillErrorCodes.ExecutionTimedOut, "Timed out waiting for AiMoGH component execution to finish");
        }

        /// <summary>
        /// 组件状态/提示写入是尽力而为的:UI 投递失败不得吞掉或改写已产出的执行结果。
        /// 真正必须成功的 UI 提交(解算提交)不走此路径,失败即让 run 失败。
        /// </summary>
        void TryWriteToComponent(Action write)
        {
            try
            {
                uiDispatcher.Invoke(write);
            }
            catch (Exception ex)
            {
                Printer.Add("AiMoGH component UI update failed:\r\n   {0}", ex.Message);
            }
        }

        static GHScriptSource LoadScriptPackage(string dllPath)
        {
            if (!GhScriptPackageIO.TryRead(GhScriptPackageIO.GetSameScriptPath(dllPath), out GhScriptPackage package))
            {
                return null;
            }
            return new GHScriptSource(
                package.Usings,
                package.Mains,
                package.Functions,
                package.Classes,
                package.ExternalReferences,
                package.Parameters,
                package.HasPublicCustomizedClasses,
                package.DisplayLabel);
        }

        public bool TryGetSkillRunBusyDetail(out string detail)
        {
            lock (runLock)
            {
                if (currentRun == null)
                {
                    detail = "";
                    return false;
                }

                detail = string.Format("Busy for {0:f1} sec", (DateTime.UtcNow - currentRunStartedUtc).TotalSeconds);
                return true;
            }
        }

        /// <summary>产出失败终态并同步推进状态机(终态不可逆:已终态则报告作废,以先到者为准)。</summary>
        static ExecutionReport Fault(GhRunContext run, string errorCode, string errorDetail)
        {
            run.State.TryAdvance(ExecutionStatus.Failed);
            return ExecutionReport.Fault(run.RunId, ExecutionStatus.Failed, errorCode, errorDetail);
        }

        /// <summary>
        /// 两阶段提交辅助方法：加载候选 DLL，但不修改实例字段。
        /// 成功时返回已初始化的新 executor，失败时释放候选对象并报告错误。
        /// </summary>
        bool TryLoadDllCandidate(string candidateDllPath, GHScriptSource candidateScript,
            out GHAiMoExecutor newExecutor, out string error)
        {
            error = "";
            newExecutor = null;

            dllLoader.LoadExternalAssemblies(candidateScript.ExternalAssembliesPaths, out string errorLoadExternal);

            // 若路径未变且已有可用 executor，则复用（避免重复加载相同 DLL）
            if (m_Executor != null && m_Executor.CurrentDllPath == candidateDllPath)
            {
                newExecutor = m_Executor;
                error = errorLoadExternal;
                return true;
            }

            GHAiMoExecutor candidate = dllLoader.LoadScriptDll(candidateDllPath, candidateScript, out string loadError);
            error = string.IsNullOrEmpty(loadError)
                ? errorLoadExternal
                : errorLoadExternal + "\r\n" + loadError;

            if (candidate == null)
            {
                return false;
            }

            candidate.CurrentInstance.SetComponent(owner, Printer);
            candidate.Onload();
            newExecutor = candidate;
            return true;
        }

        bool LoadDll(out string error)
        {
            error = "";
            if (m_Executor != null && m_Executor.CurrentDllPath != m_CurrentDllFile)
            {
                m_Executor.Dispose();
                m_Executor = null;
            }

            dllLoader.LoadExternalAssemblies(CurrentScript.ExternalAssembliesPaths, out string errorLoadExternal);
            if (m_Executor == null)
            {
                m_Executor = dllLoader.LoadScriptDll(m_CurrentDllFile, CurrentScript, out error);
            }
            if (!string.IsNullOrEmpty(error))
            {
                error = errorLoadExternal + "\r\n" + error;
            }
            else
            {
                error = errorLoadExternal;
            }
            if (m_Executor != null)
            {
                m_Executor.CurrentInstance.SetComponent(owner, Printer);
                m_Executor.Onload();
            }
            return m_Executor != null;
        }

        bool m_InitDataAccess = false;

        public void BeforeSolveInstance()
        {
            lock (solveLock)
            {
                // 恰一次消费票据:无票据的解算(用户手动触发/迟到回调)不与任何 run 关联。
                solvingRun = expectedSolveRun;
                solvingGeneration = expectedSolveGeneration;
                expectedSolveRun = null;
                solveError = "";
                solveStopwatch.Restart();
            }
            solvingRun?.State.TryAdvanceThrough(ExecutionStatus.Running);

            m_InitDataAccess = false;
            Printer.Clear();
            if (m_Executor != null)
            {
                // 目标注入必须在 BeforeSolveInstance 之前:用户重写的 BeforeSolveInstance 就可能 Bake。
                m_Executor.CurrentInstance.SetTargetDocument(pendingTargetDocument);
                m_Executor.CurrentInstance.ResetResult();
                m_Executor.CurrentInstance.ResetBaseDrawing();
                m_Executor.CurrentInstance.BeforeSolveInstance();
                m_Executor.CurrentInstance.ClearShow();
            }
        }

        /// <summary>本次解算的目标 Rhino 文档,由 <see cref="RunSkill"/> 在触发解算之前解析。</summary>
        RhinoDoc pendingTargetDocument;

        public void AfterSolveInstance()
        {
            try
            {
                m_Executor?.CurrentInstance.AfterSolveInstance();
            }
            catch (Exception ex)
            {
                SetSolveError("AfterSolveInstance Exception:\r\n   " + ex.Message + "\r\n" + ex.StackTrace);
                ReportRuntimeError(ex.Message);
            }

            Printer.DoSync();
            // 解算结束即断开目标:留着它意味着迟到的事件回调仍能 Bake 到一个陈旧甚至已关闭的文档,
            // 而那些改动落在本 run 的回滚范围之外。
            m_Executor?.CurrentInstance.ClearTargetDocumentAfterRun();

            GhRunContext run;
            long generation;
            string error;
            TimeSpan elapsed;
            lock (solveLock)
            {
                run = solvingRun;
                generation = solvingGeneration;
                error = solveError;
                solveStopwatch.Stop();
                elapsed = solveStopwatch.Elapsed;
                solvingRun = null;
            }

            if (run == null)
            {
                return;
            }

            ScriptReturnValue result = m_Executor != null ? m_Executor.CurrentInstance.Result : ScriptReturnValue.None;
            // generation 不匹配（run 已取消/超时）时 TryComplete 变 no-op，迟到的解算不污染新 run。
            run.TryComplete(run.RunId, generation,
                BuildReport(run.RunId, error, result, Printer.GetLinesSnapshot(), elapsed));
        }

        public void SolveInstance(IGH_DataAccess DA)
        {
            if (m_Executor == null)
            {
                return;
            }

            try
            {
                if (!m_InitDataAccess)
                {
                    m_InitDataAccess = true;
                    m_Executor.CurrentInstance.SetDataAccess(
                        DA,
                        m_Executor.Inputs.Select(x => x.ParamName).ToArray(),
                        m_Executor.Outputs.Select(x => x.ParamName).ToArray());
                }
                m_Executor.CurrentInstance.SolveInstance();
            }
            catch (Exception ex)
            {
                SetSolveError("SolveInstance Exception:\r\n   " + ex.Message + "\r\n" + ex.StackTrace);
                ReportRuntimeError(ex.Message);
                Printer.Add("SolveInstance Exception:\r\n   {0}\r\n{1}", ex.Message, ex.StackTrace);
            }
        }

        void SetSolveError(string errorText)
        {
            lock (solveLock)
            {
                if (string.IsNullOrWhiteSpace(solveError) && !string.IsNullOrWhiteSpace(errorText))
                {
                    solveError = errorText;
                }
            }
        }

        void ReportRuntimeError(string message)
        {
            // 尽力而为:提示写入失败不得中断 AfterSolveInstance,否则终态报告丢失、等待方空等到超时。
            TryWriteToComponent(() => owner.AddRuntimeMessage(GH_RuntimeMessageLevel.Error, message));
        }

        static ExecutionReport BuildReport(
            Guid runId, string error, ScriptReturnValue result, string[] prints, TimeSpan elapsed)
        {
            ExecutionReport report = string.IsNullOrWhiteSpace(error)
                ? ExecutionReport.Succeeded(runId)
                : ExecutionReport.Fault(runId, ExecutionStatus.Failed, SkillErrorCodes.RuntimeFailed, error);
            report.CompileSucceeded = true;
            report.Prints = prints ?? Array.Empty<string>();
            report.ResultType = result.GetResultType();
            report.ResultText = result.GetResultText();
            report.Timings = new Timings() { RunMs = elapsed.TotalMilliseconds };
            // GH 原生 undo 无法保证一步撤销整个解算的副作用，据实上报而非伪装完整可撤销。
            report.UndoInfo = new UndoInfo() { RunId = runId, Complete = false, Label = "Grasshopper solution" };
            return report;
        }

        public BoundingBox ClippingBox => m_Executor?.CurrentInstance.ClippingBox ?? BoundingBox.Empty;
        public bool DrawViewportMeshesBase => m_Executor?.CurrentInstance.DrawViewportMeshesBase ?? true;
        public bool DrawViewportWiresBase => m_Executor?.CurrentInstance.DrawViewportWiresBase ?? true;

        public void DrawViewportMeshes(IGH_PreviewArgs args)
        {
            m_Executor?.CurrentInstance.DrawViewportMeshes(args);
        }

        public void DrawViewportWires(IGH_PreviewArgs args)
        {
            m_Executor?.CurrentInstance.DrawViewportWires(args);
        }

        public Bitmap Icon => m_Executor?.CurrentInstance.Icon ?? Properties.Resources.Logo24;

        public void Dispose()
        {
            // 组件被删除/文档关闭时取消在飞的 run,等待方立即收敛到 Cancelled 而非空等到超时。
            lock (runLock)
            {
                currentRun?.Cancel();
            }
            m_Executor?.Dispose();
            m_Executor = null;
            m_PipeServer?.Dispose();
            m_PipeServer = null;
            dllLoader.Dispose();
        }

        public void Write(GH_IWriter writer)
        {
            writer.SetDouble("ScriptIOVersion", GHScriptSource.IOVersion);
            CurrentScript.Write(writer);
            writer.SetString("DllPath", m_CurrentDllFile);

            if (!string.IsNullOrEmpty(m_CurrentDllFile) && File.Exists(m_CurrentDllFile))
            {
                try
                {
                    var bytes = File.ReadAllBytes(m_CurrentDllFile);
                    writer.SetByteArray("CurrentDllFile", bytes);
                }
                catch (Exception ex)
                {
                    RhinoApp.WriteLine("AiMo GH Component Write Error (ReadAllBytes)" + ex.Message);
                }
            }
        }

        public bool Read(GH_IReader reader, out string error)
        {
            double version = reader.GetDouble("ScriptIOVersion");
            if (version > GHScriptSource.IOVersion)
            {
                error = "Cannot read new version AiMoScript, please update aimo";
                return false;
            }
            try
            {
                CurrentScript.Read(reader);

                string path = reader.GetString("DllPath");
                m_CurrentDllFile = path;

                if (!string.IsNullOrEmpty(path))
                {
                    bool dllReady = true;
                    if (!File.Exists(path))
                    {
                        string fileName = Path.GetFileName(path);
                        string directory = Path.GetDirectoryName(path);
                        if (Directory.Exists(directory))
                        {
                            dllReady = TryRestoreDll(reader, path);
                        }
                        else
                        {
                            string localUserPath = Path.Combine(AiMo.Common.Paths.PathManager.TempDllFolder, fileName);
                            m_CurrentDllFile = localUserPath;
                            if (!File.Exists(localUserPath))
                            {
                                dllReady = TryRestoreDll(reader, localUserPath);
                            }
                        }
                    }

                    if (dllReady)
                    {
                        LoadDll(out error);
                    }
                    else
                    {
                        // 存档里没有 DLL 副本(保存时 DLL 已不在磁盘上),而原路径在本机也不存在。
                        // **脚本文本已经读进来了** —— 先前这里让 GetByteArray 抛出去,整条 Read 失败,
                        // 于是连带把用户唯一还剩的那份代码一起丢掉、双击也编辑不了。
                        // 降级成可见的警告:电池照常载入,双击可编辑,重跑一次即可重新生成 DLL。
                        MissingCompiledAssembly = true;
                        error = "";
                    }
                }
            }
            catch (Exception e)
            {
                error = "Cannot read AiMoScript in GH Components.\n" + e.Message;
                return false;
            }
            error = "";
            return true;
        }

        /// <summary>
        /// 读档时存档里没有可用的 DLL 副本。脚本文本仍然可用,只是不能解算 —— 组件据此给一条警告。
        /// </summary>
        public bool MissingCompiledAssembly { get; private set; }

        /// <summary>
        /// 从存档还原 DLL 副本。`Write` 只在 DLL 仍在磁盘上时写 `CurrentDllFile`,
        /// 所以这一项**本来就可能不存在**,缺失不是异常情况,不该以抛出收场。
        ///
        /// (GH_IO 只给标量提供 `TryGetXxx`,字节数组没有对应重载,故先问 <c>ItemExists</c>;
        /// 取值仍兜一层 —— 项存在但类型对不上时 `GetByteArray` 一样会抛。)
        /// </summary>
        static bool TryRestoreDll(GH_IReader reader, string targetPath)
        {
            if (!reader.ItemExists("CurrentDllFile"))
            {
                return false;
            }
            byte[] bytes;
            try
            {
                bytes = reader.GetByteArray("CurrentDllFile");
            }
            catch
            {
                return false;
            }
            if (bytes == null || bytes.Length == 0)
            {
                return false;
            }
            File.WriteAllBytes(targetPath, bytes);
            return true;
        }

        #region AttributesExtension

        public void ComponentAdditionalLayout(RectangleF bounds)
        {
            m_Executor?.CurrentInstance.ComponentAdditionalLayout(bounds);
        }

        public void ComponentAdditionalRender(GH_Canvas canvas, Graphics graphics)
        {
            m_Executor?.CurrentInstance.ComponentAdditionalRender(canvas, graphics);
        }

        public bool ComponentAdditionalIsPickRegion(PointF point)
        {
            return m_Executor?.CurrentInstance.ComponentAdditionalIsPickRegion(point) ?? false;
        }

        public GH_ObjectResponse ComponentAdditionalRespondToMouseDown(GH_Canvas sender, GH_CanvasMouseEvent e, Func<GH_Canvas, GH_CanvasMouseEvent, GH_ObjectResponse> func)
        {
            if (m_Executor == null) return func(sender, e);
            return m_Executor.CurrentInstance.ComponentAdditionalRespondToMouseDown(sender, e);
        }

        public GH_ObjectResponse ComponentAdditionalRespondToMouseMove(GH_Canvas sender, GH_CanvasMouseEvent e, Func<GH_Canvas, GH_CanvasMouseEvent, GH_ObjectResponse> func)
        {
            if (m_Executor == null) return func(sender, e);
            return m_Executor.CurrentInstance.ComponentAdditionalRespondToMouseMove(sender, e);
        }

        public GH_ObjectResponse ComponentAdditionalRespondToMouseUp(GH_Canvas sender, GH_CanvasMouseEvent e, Func<GH_Canvas, GH_CanvasMouseEvent, GH_ObjectResponse> func)
        {
            if (m_Executor == null) return func(sender, e);
            return m_Executor.CurrentInstance.ComponentAdditionalRespondToMouseUp(sender, e);
        }

        #endregion
    }
}
