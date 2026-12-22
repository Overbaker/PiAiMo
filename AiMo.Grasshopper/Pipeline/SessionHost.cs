// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Core.Pipeline;
using AiMo.Common.Canvas;
using AiMo.Common.Execution;
using AiMo.Common.Router;
using AiMo.Common.Session;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Grasshopper.Component;
using AiMo.Grasshopper.Connector;
using Grasshopper;
using Grasshopper.Kernel;
using Rhino;
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Threading;

namespace AiMo.Grasshopper.Pipeline
{
    class SessionHost : SessionHostBase
    {
        sealed class RunnerRegistration
        {
            public GH_Document Document { get; set; }
            public Guid DocumentId { get; set; }
            public string DocumentName { get; set; } = "";
            public Guid InstanceId { get; set; }
            public string DisplayTag { get; set; } = "";
            public ScriptRunner Runner { get; set; }
            public long RegistrationOrder { get; set; }

            public string Describe()
            {
                string documentName = string.IsNullOrWhiteSpace(DocumentName) ? "(Unnamed GH Document)" : DocumentName;
                return $"{DisplayTag} | Doc={documentName} [{DocumentId}] | Instance={InstanceId}";
            }
        }

        sealed class ResolutionResult
        {
            public string StatusCode { get; set; } = ControlPipeProtocol.StatusReady;
            public string Detail { get; set; } = "";
            public Guid DocumentId { get; set; }
            public bool CreateWorkController { get; set; }
            public RunnerRegistration Registration { get; set; }
            public RunnerRegistration[] RegistrySnapshot { get; set; }
        }

        static readonly Lazy<SessionHost> lazy = new Lazy<SessionHost>(() => new SessionHost());

        /// <summary>
        /// 只串行「建 work 控制器」这一件事。**独立于 <see cref="SyncRoot"/>**:创建要投递到 UI 线程,
        /// 持 SyncRoot 会与 UI 线程互等。取锁顺序恒为 creationGate → SyncRoot,不存在反向路径。
        /// </summary>
        readonly object creationGate = new object();
        readonly List<RunnerRegistration> registrations = new List<RunnerRegistration>();
        readonly Dictionary<string, SkillRunTargetInfo> sessionTargetInfos = new Dictionary<string, SkillRunTargetInfo>();
        /// <summary>
        /// 同一文档的竞争写入按到达顺序排队,最长等 120 秒再报 <c>TargetAiMoGHBusy</c>
        /// (target-session「GH 目标 lease 原子性」;harness-orchestration 决策 7 由拒绝改为排队)。
        /// </summary>
        static readonly TimeSpan LeaseQueueWait = TimeSpan.FromSeconds(120);
        readonly TargetLeaseRegistry leases = new TargetLeaseRegistry(null, LeaseQueueWait);
        long nextRegistrationOrder = 0;

        protected override ControlPipeServerBase CreateControlPipeServer() => new ControlPipeServer(this);

        protected override void OnDisposing()
        {
            // 排队者先逐出(HostTerminated),再回收已终止的租约;仍在跑的租约继续由各自的围栏决定。
            leases.RejectWaiters();
            leases.ReleaseAll();
            registrations.Clear();
            sessionTargetInfos.Clear();
        }

        SessionHost()
        {
        }

        public static SessionHost Instance => lazy.Value;
        public void Register(GH_Document document, AiMoComponent component, ScriptRunner runner)
        {
            EnsureStarted();
            lock (SyncRoot)
            {
                registrations.RemoveAll(x => AiMo.Host.Runtime.GhRuntimeIdentityPolicy.SameRegistration(
                    x.Document, x.Runner, x.InstanceId, document, runner, component.InstanceGuid));
                registrations.Add(new RunnerRegistration()
                {
                    Document = document,
                    DocumentId = document.DocumentID,
                    DocumentName = document.DisplayName,
                    InstanceId = component.InstanceGuid,
                    DisplayTag = component.DisplayTag,
                    Runner = runner,
                    RegistrationOrder = ++nextRegistrationOrder,
                });
            }
        }

        public void Unregister(GH_Document document, Guid instanceId, ScriptRunner runner)
        {
            Guid documentId = document != null ? document.DocumentID : Guid.Empty;
            lock (SyncRoot)
            {
                List<RunnerRegistration> removed = registrations
                    .Where(x => AiMo.Host.Runtime.GhRuntimeIdentityPolicy.RemovesRegistration(
                        x.Document, x.Runner, x.InstanceId, document, runner, instanceId))
                    .ToList();
                registrations.RemoveAll(removed.Contains);
                // 关文档 / 删组件同样须释放 lease,否则该目标键被永久占用。
                foreach (RunnerRegistration item in removed)
                {
                    if (AiMo.Host.Runtime.GhRuntimeIdentityPolicy.CanReleaseDocumentLease(item.Document,
                        registrations.Where(x => x.DocumentId == item.DocumentId).Select(x => (object)x.Document)))
                        ReleaseLeaseForKey_NoLock(TargetKey.ForRun(TargetScope.GhDocument, item.DocumentId));
                }
            }
        }

        /// <summary>
        /// 会话绑定存储。**进程内** —— handle 是进程绑定的,落盘保留到宿主重启之后不产生任何可用能力。
        /// (GH 的持久键本来天然稳定 —— <c>DocumentID</c> 与 <c>InstanceGuid</c> 都存在 .gh 存档里 ——
        /// 但那份稳定性现在没有用武之地:绑定活不过本进程。)
        ///
        /// **立即初始化,不再延迟**:存储现在自己持有状态,`??=` 下并发首次命中会造出两个实例、
        /// 各存各的绑定,落败那一份里的绑定当场蒸发 —— 而它的 handle 已经交给调用方了。
        /// </summary>
        readonly SessionBindingStore bindings = new SessionBindingStore();

        /// <summary>
        /// 建会话:解析目标 → 分配会话管道 → 返回管道名与目标。**不构造协议帧** ——
        /// 响应格式属于 <see cref="ControlPipeServer"/>,与 Rhino 侧形状一致,否则两端会各自演化。
        /// </summary>
        public string CreateSession(
            out SkillRunTargetInfo targetInfo,
            out ControlSessionId controlSessionId,
            string targetInstanceId, string targetDocumentId, string targetDocumentName,
            string agentId = "", string conversationId = "",
            TargetScope scope = TargetScope.GhComponent,
            Guid requestedRhinoDocumentId = default)
        {
            // SessionHost 是进程单例，但 sessions 是多项集合；每次 Create 必须有自己的身份。
            controlSessionId = ControlSessionId.New();
            return CreateSessionCore(
                out targetInfo, controlSessionId,
                targetInstanceId, targetDocumentId, targetDocumentName,
                agentId, conversationId, scope, requestedRhinoDocumentId);
        }

        /// <summary>
        /// 这条错误响应说的是不是"绑定指的目标已经不在了"。
        /// 只认这几个码 —— 忙 / 歧义 / 创建失败都意味着目标还在,那些不是 handle 过期。
        /// </summary>
        static bool IsMissingTarget(string response, out string detail)
        {
            detail = "";
            if (!ControlPipeProtocol.TryParseErrorResponse(response, out string code, out string parsedDetail))
            {
                return false;
            }
            if (code != ControlPipeProtocol.StatusTargetAiMoGHNotFound
                && code != ControlPipeProtocol.StatusTargetDocumentNotFound
                && code != ControlPipeProtocol.StatusNoAiMoGHRegistered
                && code != ControlPipeProtocol.StatusNoAiMoGHRegisteredInDocument)
            {
                return false;
            }
            detail = parsedDetail;
            return true;
        }

        string CreateSessionCore(
            out SkillRunTargetInfo targetInfo,
            ControlSessionId controlSessionId,
            string targetInstanceId, string targetDocumentId, string targetDocumentName,
            string agentId, string conversationId,
            TargetScope scope,
            Guid requestedRhinoDocumentId = default)
        {
            // Host / GhDocument 范围**不需要也不创建** AiMoGH 组件:typed operation 直接作用于画布,
            // 为了跑一次 gh_get_canvas_state 而往用户画布上放一个组件是纯粹的副作用。
            // 只有代码 lane(GhComponent)才必须有组件 —— 脚本得装在某个组件上才能解算。
            if (scope != TargetScope.GhComponent)
            {
                string componentlessPipe = CreateComponentlessSession(
                    out targetInfo, scope, targetDocumentId, targetDocumentName, requestedRhinoDocumentId);
                // 缺陷 11.3:这条路径此前**直接 return**,从不写绑定 —— 于是 Host / GhDocument 两档
                // 照常拿到 ControlSessionId 与 TargetHandle,而任何 resume 都必然失败,
                // 且调用方要到 resume 那一刻才发现自己拿的是个死 handle。
                BindSession(controlSessionId, agentId, conversationId, scope, targetInfo);
                return componentlessPipe;
            }

            // 先探测:若还需先建 work 组件,该路径要投递到 UI 线程,故不能持 SyncRoot(否则与 UI 线程互等)。
            ResolutionResult probe = ResolveRunner(targetInstanceId, targetDocumentId, targetDocumentName);
            if (IsReady(probe) && probe.CreateWorkController)
            {
                // **建控制器这件事必须串行**:两个并发请求都会看到「没有控制器」,于是都去建;
                // 第二个撞上第一个刚触发的解算,`SolutionState != PostProcess`,报 ComponentCreationFailed ——
                // 那个码读起来像「环境坏了」,实际只是撞车、该重试(2026-07-27 真机复现)。
                // 用一把**只管创建**的独立锁:不持 SyncRoot,故与 UI 线程无互等;
                // 取锁顺序恒为 creationGate → SyncRoot(ResolveRunner 内部取 SyncRoot),不会反向。
                lock (creationGate)
                {
                    // 双检:等到锁时另一个请求可能已经建好并注册。此时**复用**它,而不是再放一个 ——
                    // 再放一个会让同一文档出现两个控制器,后续解析直接变成 MultipleAiMoGHRegisteredInDocument。
                    ResolutionResult recheck = ResolveRunner(targetInstanceId, targetDocumentId, targetDocumentName);
                    if (IsReady(recheck) && recheck.CreateWorkController)
                    {
                        targetInstanceId = CreateWorkComponentInDocument(recheck.DocumentId).ToString();
                        targetDocumentId = recheck.DocumentId.ToString();
                        targetDocumentName = "";
                    }
                }
            }

            PipeServer pipeServer;

            // Resolve off SyncRoot: document enumeration and CurrentTarget require the UI thread.
            ResolutionResult resolution = ResolveRunner(targetInstanceId, targetDocumentId, targetDocumentName);
            if (!IsReady(resolution))
            {
                throw new InvalidOperationException(
                    ControlPipeProtocol.BuildErrorResponse(resolution.StatusCode, resolution.Detail));
            }
            if (resolution.CreateWorkController)
            {
                throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                    ControlPipeProtocol.StatusTargetAiMoGHNotFound, targetDocumentId));
            }
            RunnerRegistration selected = resolution.Registration;
            SkillRunTargetInfo frozen = null;
            GhUiThread.Dispatcher.Invoke(() =>
            {
                SkillRunTargetInfo live = selected.Runner.CurrentTarget;
                if (live.DocumentId != selected.DocumentId || live.InstanceId != selected.InstanceId
                    || FindOpenDocument(live.DocumentId) == null)
                    throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                        ControlPipeProtocol.StatusTargetAiMoGHNotFound, selected.Describe()));
                frozen = live.WithGeneration(live.TargetGeneration);
                if (requestedRhinoDocumentId != Guid.Empty)
                {
                    if (new GhRhinoDocumentSource().Find(requestedRhinoDocumentId) == null)
                        throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                            ControlPipeProtocol.StatusTargetDocumentNotFound, requestedRhinoDocumentId.ToString()));
                    frozen.RhinoDocumentId = requestedRhinoDocumentId;
                }
            });

            // Revalidate the selected registration after the unlocked UI observation.
            lock (SyncRoot)
            {
                if (resolution.RegistrySnapshot == null || !resolution.RegistrySnapshot.SequenceEqual(registrations))
                    throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                        SkillErrorCodes.TargetChanged, "Grasshopper controller registrations changed while creating the session."));
                targetInfo = frozen;
                pipeServer = new PipeServer(selected.Runner, targetInfo, scope);
                pipeServer.Disconnected += OnPipeDisconnected;
                TrackSession(pipeServer);
                sessionTargetInfos[pipeServer.CurrentServerName] = targetInfo;
            }

            try
            {
                pipeServer.StartServer();
            }
            catch
            {
                ReleaseSession(pipeServer);
                throw;
            }

            // 绑定的键就是这个会话 id,**不再要求一个持久文档键**(旧门槛是画布文档 id 非空)。
            BindSession(controlSessionId, agentId, conversationId, scope, targetInfo);
            return pipeServer.CurrentServerName;
        }

        /// <summary>
        /// 写会话绑定。**三档 scope 走同一处**(缺陷 11.3):此前只有 GhComponent 那条路径写绑定,
        /// Host / GhDocument 拿得到 handle 却 resume 不了。绑定里记的 <paramref name="scope"/>
        /// 正是 resume 用来重建**同一层级**会话的依据,所以三档都必须如实写进去。
        /// </summary>
        void BindSession(
            ControlSessionId controlSessionId, string agentId, string conversationId,
            TargetScope scope, SkillRunTargetInfo targetInfo)
        {
            if (string.IsNullOrEmpty(agentId)) return;

            bindings.Upsert(
                controlSessionId, agentId, conversationId,
                HostInstanceIdentity.Current, scope, TargetRef.From(targetInfo));
        }

        /// <summary>
        /// 按持久绑定恢复会话。只恢复绑定并对 live target 重验证:文档没开、组件被删都明确失败,
        /// **绝不自动改绑到活动画布上的另一个组件**。
        /// </summary>
        public string ResumeSession(
            out SkillRunTargetInfo targetInfo, out ControlSessionId controlSessionId,
            string requestedControlSessionId, string agentId)
        {
            EnsureStarted();
            var parsedControlSessionId = new ControlSessionId(requestedControlSessionId);
            SessionBindingLookup lookup =
                bindings.ResolveBySession(parsedControlSessionId, agentId, out SessionBinding binding);
            if (lookup != SessionBindingLookup.Found)
            {
                // 三种成因都归 TargetHandleExpired。早先报 TargetAiMoGHNotFound —— 那说的是"找不到组件",
                // 会把调用方引去查画布,而绑定压根就不在,问题不在组件上。
                throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                    ControlPipeProtocol.StatusTargetHandleExpired,
                    lookup == SessionBindingLookup.AmbiguousPrefix
                        ? "The handle's session prefix matches more than one binding."
                        : "No stored binding for this control session."));
            }
            // 恢复只分配新的传输管道,控制会话身份取**绑定里存的那个完整值**,不是请求里那个。
            // target handle 只带 32 位 id 的前 8 位,拿它回写会把存储里的完整 id 永久截断,
            // 于是"用短形式查一次"就悄悄改写了完整 id 那条精确路径。请求值只用于查找。
            controlSessionId = binding.ControlSessionId;
            // 恢复**绑定自己记着的那一档**,不再硬编码 GhComponent。
            // 眼下两者等价 —— 只有组件会话写得进绑定,所以 Scope 恒是 GhComponent;
            // 但写死的那版会在 componentless 会话可绑定的那天变成一个静默的错档恢复。
            try
            {
                return CreateSessionCore(
                    out targetInfo,
                    controlSessionId,
                    binding.LastTarget.InstanceId.ToString(),
                    binding.LastTarget.DocumentId.ToString(),
                    "",
                    agentId,
                    binding.ConversationId,
                    binding.Scope,
                    // **绑定里存的 Rhino 文档必须传回去。** 不传的话 componentless 会话会重新捕获
                    // 当时的 `ActiveDoc` —— 那正是 resume 明令禁止的"自动绑定活动文档",
                    // 而且 GH handle 不编码 RhinoDocumentId,Router 侧的活体比对也发现不了这次漂移。
                    binding.LastTarget.RhinoDocumentId);
            }
            catch (InvalidOperationException ex) when (IsMissingTarget(ex.Message, out string detail))
            {
                // 绑定还在、它指的组件或文档已经不在了 —— 按失效规则这是 handle 过期(task 4.18)。
                // **只翻译"目标不见了"这一类**:目标忙、注册歧义都说明目标还在,原样透出去,
                // 把它们也压成过期会让调用方去重建会话,而它真正该做的是重试或消歧。
                throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                    ControlPipeProtocol.StatusTargetHandleExpired, detail));
            }
        }

        /// <summary>
        /// 执行一次 skill run。lease 按 **run** 获取(键=文档+组件,持有者=请求携带的 RunId,
        /// 截止=请求携带的 DeadlineUtc),并在成功/失败/取消/超时任一终态的 finally 释放。
        /// lease 归 **run** 所有,所以断管不释放它(会话本身不再占用目标键);
        /// 只有「目标本身没了」(关文档 / 删组件)才走 <see cref="ReleaseLeaseForKey_NoLock"/> 强制回收(task 8.7)。
        /// </summary>
        /// <summary>
        /// 建一个**不绑组件**的会话。GhDocument 需要一块画布,Host 连画布都不需要。
        /// 目标一旦定下就冻住,之后每次执行按 id 复验 —— 与组件会话同一条规则,只是身份里没有 InstanceId。
        /// </summary>
        string CreateComponentlessSession(
            out SkillRunTargetInfo targetInfo, TargetScope scope,
            string targetDocumentId, string targetDocumentName,
            Guid requestedRhinoDocumentId = default)
        {
            GH_Document document = null;
            if (scope == TargetScope.GhDocument)
            {
                GrasshopperTargetSelection selection = GrasshopperTargetSelector.ResolveDocument(
                    GetOpenDocuments_NoLock(), targetDocumentId, targetDocumentName);
                if (selection.StatusCode != ControlPipeProtocol.StatusReady)
                {
                    throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                        selection.StatusCode, selection.Detail));
                }
                GhUiThread.Dispatcher.Invoke(() => document = FindOpenDocument(selection.SelectedDocumentId));
                if (document == null) throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                    ControlPipeProtocol.StatusTargetDocumentNotFound, selection.SelectedDocumentId.ToString()));
            }

            // **请求给了就用请求的**(缺陷 14.4)。回落捕获活动文档只在调用方没指定时才发生 ——
            // 此前无条件捕获,于是"烘焙到哪个 Rhino 文档"这件事调用方根本表达不了,
            // 而它表达的意图被静默丢弃、执行落在当时恰好活动的那个文档上。
            //
            // 与组件会话同一条规则:目标只在建会话时定一次,之后按 id 复验。这里只改**来源**。
            Guid rhinoDocumentId = requestedRhinoDocumentId;
            SkillRunTargetInfo frozen = null;
            GhUiThread.Dispatcher.Invoke(() =>
            {
                var rhinoDocuments = new GhRhinoDocumentSource();
                if (rhinoDocumentId == Guid.Empty)
                    rhinoDocumentId = rhinoDocuments.CaptureSessionTargetDocument(out _, document);
                else if (rhinoDocuments.Find(rhinoDocumentId) == null)
                    throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                        ControlPipeProtocol.StatusTargetDocumentNotFound, rhinoDocumentId.ToString()));
                if (document != null && FindOpenDocument(document.DocumentID) == null)
                    throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                        ControlPipeProtocol.StatusTargetDocumentNotFound, document.DocumentID.ToString()));
                frozen = new SkillRunTargetInfo
                {
                    RhinoDocumentId = rhinoDocumentId,
                    DocumentId = document?.DocumentID ?? Guid.Empty,
                    DocumentName = document?.DisplayName ?? "",
                    DisplayTag = scope.ToString(),
                    TargetGeneration = document == null ? 1 : Operations.GhTargetGenerations.Current(document.DocumentID),
                };
            });
            targetInfo = frozen;

            PipeServer pipeServer;
            lock (SyncRoot)
            {
                pipeServer = new PipeServer(runner: null, targetInfo, scope);
                pipeServer.Disconnected += OnPipeDisconnected;
                TrackSession(pipeServer);
                sessionTargetInfos[pipeServer.CurrentServerName] = targetInfo;
            }
            pipeServer.StartServer();
            return pipeServer.CurrentServerName;
        }

        /// <summary>
        /// GH lane 的**唯一**执行入口。两条 lane 在这里汇合:代码 lane 需要一个组件(<paramref name="runner"/>)
        /// 才能装脚本解算;operation lane 直接作用于画布,不需要组件,故 <paramref name="runner"/> 可为 null。
        ///
        /// lease、世代围栏、deadline、终态都归这里管 —— 放在 <c>ScriptRunner</c> 里的话,
        /// 无组件会话就完全绕过了它们。
        /// </summary>
        public ExecutionReport ExecuteRun(ScriptRunner runner, SkillRunTargetInfo sessionTarget,
            TargetScope sessionScope, ExecutionRequest request, CancellationToken cancellationToken)
        {
            bool isOperation = request.Kind == ExecutionKind.Operation;
            SkillRunTargetInfo target = sessionTarget;
            if (!SessionTargetPolicy.TryNormalize(TargetKind.Grasshopper, sessionScope, target,
                request, out SkillRunTargetSelector normalized, out string mismatch))
                return ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed, SkillErrorCodes.TargetChanged, mismatch);
            request.Target = normalized;
            cancellationToken.ThrowIfCancellationRequested();

            if (runner == null && !isOperation)
            {
                // 代码 lane 没有组件就无处装脚本。明确失败,而不是顺手在用户画布上放一个。
                return ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed, SkillErrorCodes.TargetInfoMissing,
                    "The code lane needs an AiMoGH component; this session was created without one.");
            }
            if (request.DeadlineUtc == default)
            {
                return ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed, SkillErrorCodes.InvalidRequest,
                    "Execution request carries no DeadlineUtc.");
            }

            cancellationToken.ThrowIfCancellationRequested();
            TargetKey key = LeaseKeyFor(sessionScope, target);
            var fence = new RunTerminationFence();
            // 竞争者在租约队列里按到达顺序等待(最长 LeaseQueueWait),取消即出队(抛 OperationCanceledException,
            // 由 HostExecutionBoundary 归为 Cancelled / TimedOut)。等满、截止已过、宿主关闭各有自己的码。
            if (!leases.TryAcquire(key, request.RunId, request.DeadlineUtc, fence, cancellationToken, out _, out string refusal))
            {
                return ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed, refusal,
                    refusal == SkillErrorCodes.TargetAiMoGHBusy
                        ? $"Target {target.DisplayTag} stayed leased by another run for {leases.QueueWait.TotalSeconds:0}s of queueing."
                        : $"Target {target.DisplayTag} was not leased: {refusal}.");
            }
            try
            {
                cancellationToken.ThrowIfCancellationRequested();
                // Frozen-frame validation precedes admission, but live UI validation must not:
                // a contender would otherwise wait inside the UI queue behind the owner's solution —
                // unbounded, not FIFO and outside the lease queue's 120 s limit and cancellation.
                if (runner != null)
                {
                    SkillRunTargetInfo live = null;
                    GhUiThread.Dispatcher.Invoke(() =>
                    {
                        cancellationToken.ThrowIfCancellationRequested();
                        live = runner.CurrentTarget;
                    });
                    if (live.DocumentId != target.DocumentId || live.InstanceId != target.InstanceId)
                        return ExecutionReport.Fault(request.RunId, ExecutionStatus.Failed, SkillErrorCodes.TargetChanged,
                            "The session's component moved or was removed.");
                }
                cancellationToken.ThrowIfCancellationRequested();
                ExecutionReport report = isOperation
                    ? Operations.GhOperations.Execute(request, cancellationToken)
                    : runner.RunSkill(request, cancellationToken, fence);
                report.TargetInfo = target.WithGeneration(report.TargetInfo?.TargetGeneration ?? 0);
                return report;
            }
            finally
            {
                fence.CompleteProducer();
                // A component can finish before the rest of the document's solution.
                if (fence.IsCompleted) leases.Release(key, request.RunId);
                else _ = fence.Completion.ContinueWith(_ => leases.Release(key, request.RunId),
                    CancellationToken.None, System.Threading.Tasks.TaskContinuationOptions.ExecuteSynchronously,
                    System.Threading.Tasks.TaskScheduler.Default);
            }
        }

        static TargetKey LeaseKeyFor(TargetScope scope, SkillRunTargetInfo target) =>
            TargetKey.ForRun(scope, target.DocumentId);

        /// <summary>
        /// 本进程的自述,供发现流程把一个端点名对应到一个具体 Grasshopper。
        ///
        /// **与 Rhino 侧共享同一个 `HostInstanceId`** —— 同一个进程只该在发现结果里出现一个身份,
        /// 只是 kind 不同、端点名不同。文档取自已注册的画布,去重后按 id 排序;只给 id 与显示名,不给路径。
        /// </summary>
        public HostInstanceDescriptor DescribeInstance()
        {
            // 文档取自 **GH 自己的文档服务器**，而不是"已注册 AiMoGH 组件的那些"。
            //
            // 按注册表列会漏掉用户刚打开、还没放 AiMo 组件的定义 —— 而 operation lane
            // (GhDocument 范围)本就不需要组件，于是调用方会看不到一份它完全可以操作的画布，
            // 且无从知道为什么看不到。2026-07-30 真机实测:进程里有 2 份 GH 文档，按注册表只列出 1 份。
            var documents = new List<HostDocumentDescriptor>();
            GhUiThread.Dispatcher.Invoke(new Action(() =>
            {
                GH_DocumentServer server = Instances.DocumentServer;
                if (server == null) return;

                foreach (GH_Document document in server)
                {
                    if (document == null) continue;
                    documents.Add(new HostDocumentDescriptor
                    {
                        DocumentId = document.DocumentID,
                        DisplayName = document.DisplayName ?? "",
                        AssociatedRhinoDocumentId = GhDocumentAssociations.Resolve(document) == null ? (Guid?)null : GhDocumentAssociations.Observe(document)?.RhinoDocumentId,
                        AssociationSource = GhDocumentAssociations.Observe(document)?.Source,
                        // 派活之前就能问出「这份画布现在能不能改」(sweep 11.17 的事前那一半)。
                        SolverState = GhSolverStates.Of(document),
                        // 同一次 UI 线程 Invoke 里顺带读当前世代，让调用方的**第一次** mutating 调用
                        // 就能带上正确的 expectedGeneration。未被推进过的画布读到 1，那是它真实的
                        // 当前世代，与「本宿主不上报」的哨兵 0 不同。
                        TargetGeneration = Operations.GhTargetGenerations.Current(document.DocumentID),
                        // 只有已保存到磁盘的定义才有路径（design-workflow 8.4 路径来源方案①）；未保存不上报。
                        FilePath = document.IsFilePathDefined ? HostDocumentDescriptor.SavedFilePath(document.FilePath) : null,
                        // 同一次 UI 线程回调内只读未保存状态，不改标志、不推进世代。
                        Modified = document.IsModified,
                    });
                }
            }));

            return HostInstanceReport.ForCurrentProcess(
                ControlTarget.Grasshopper,
                RhinoApp.Version?.ToString() ?? "",
                documents.OrderBy(d => d.DocumentId).ToList());
        }

        public string GetStatus(string targetInstanceId, string targetDocumentId, string targetDocumentName)
        {
            ResolutionResult resolution = ResolveRunner(targetInstanceId, targetDocumentId, targetDocumentName);
            return ControlPipeProtocol.BuildStatusResponse(resolution.StatusCode, resolution.Detail);
        }

        ResolutionResult ResolveRunner(string targetInstanceId, string targetDocumentId, string targetDocumentName)
        {
            return ResolveRunner_NoLock(targetInstanceId, targetDocumentId, targetDocumentName);
        }

        ResolutionResult ResolveRunner_NoLock(string targetInstanceId, string targetDocumentId, string targetDocumentName)
        {
            RunnerRegistration[] snapshot;
            lock (SyncRoot) snapshot = registrations.ToArray();
            List<GrasshopperDocumentCandidate> documents = GetOpenDocuments_NoLock();
            // Re-snapshot and resolve under one lock after the UI enumeration. Additions matter too:
            // a previously empty/unique candidate set may now require reuse or explicit selection.
            lock (SyncRoot)
            {
                if (!snapshot.SequenceEqual(registrations)) snapshot = registrations.ToArray();
                List<GrasshopperControllerCandidate> controllers = snapshot
                    .Select(x => new GrasshopperControllerCandidate()
                    {
                        DocumentId = x.DocumentId,
                        DocumentName = x.DocumentName,
                        InstanceId = x.InstanceId,
                        DisplayTag = x.DisplayTag,
                        RegistrationOrder = x.RegistrationOrder,
                    })
                    .ToList();

                GrasshopperTargetSelection selection = GrasshopperTargetSelector.Resolve(
                    documents,
                    controllers,
                    targetInstanceId,
                    targetDocumentId,
                    targetDocumentName);

                if (!string.Equals(selection.StatusCode, ControlPipeProtocol.StatusReady, StringComparison.Ordinal))
                {
                    return Failure(selection.StatusCode, selection.Detail);
                }

                if (selection.CreateWorkController)
                {
                    return new ResolutionResult()
                    {
                        StatusCode = ControlPipeProtocol.StatusReady,
                        Detail = selection.Detail,
                        DocumentId = selection.SelectedDocumentId,
                        CreateWorkController = true,
                        RegistrySnapshot = snapshot,
                    };
                }

                RunnerRegistration registration = snapshot.FirstOrDefault(x =>
                    x.DocumentId == selection.SelectedDocumentId &&
                    x.InstanceId == selection.SelectedInstanceId);
                if (registration == null)
                {
                    return Failure(ControlPipeProtocol.StatusTargetAiMoGHNotFound, selection.SelectedInstanceId.ToString());
                }

                ResolutionResult resolved = Ready(registration, registration.Describe());
                resolved.RegistrySnapshot = snapshot;
                return resolved;
            }
        }

        Guid CreateComponent(Guid parsedComponentGuid, Guid parsedDocumentId)
        {
            Guid createdInstanceId = Guid.Empty;
            string createError = "";
            var completed = new System.Threading.Tasks.TaskCompletionSource<bool>(
                System.Threading.Tasks.TaskCreationOptions.RunContinuationsAsynchronously);
            var fence = new RunTerminationFence();
            var ticket = new ScheduledWorkTicket(fence);
            EventHandler idle = null;
            void Detach() { if (idle != null) RhinoApp.Idle -= idle; }
            void TryCreate()
            {
                GH_Document document = FindOpenDocument(parsedDocumentId);
                if (document == null)
                {
                    createError = ControlPipeProtocol.BuildErrorResponse(
                        ControlPipeProtocol.StatusTargetDocumentNotFound, parsedDocumentId.ToString());
                    ticket.CancelBeforeStart();
                    Detach();
                    completed.TrySetResult(true);
                    return;
                }
                if (!GhSolverStates.CanMutateNow(document)) return;
                Detach();
                if (!ticket.TryStart()) { completed.TrySetResult(true); return; }
                try
                {
                    CreateComponentInDocument(document, parsedComponentGuid, ref createdInstanceId, ref createError);
                    completed.TrySetResult(true);
                }
                catch (Exception ex) { completed.TrySetException(ex); }
                finally { ticket.Complete(); }
            }
            idle = (sender, e) =>
            {
                try { TryCreate(); }
                catch (Exception ex)
                {
                    Detach();
                    ticket.CancelBeforeStart();
                    completed.TrySetException(ex);
                }
            };
            try
            {
                GhUiThread.Dispatcher.Invoke(() =>
                {
                    TryCreate(); // Idle and never-solved documents still create immediately.
                    if (!completed.Task.IsCompleted) RhinoApp.Idle += idle;
                });
                if (System.Threading.Tasks.Task.WhenAny(completed.Task,
                        System.Threading.Tasks.Task.Delay(15_000)).GetAwaiter().GetResult() != completed.Task
                    && ticket.CancelBeforeStart())
                {
                    createError = "Timed out after 15s waiting for Grasshopper document to become idle.";
                    completed.TrySetResult(true);
                }
                // Once UI work started it cannot safely be preempted. Observe its actual return.
                completed.Task.GetAwaiter().GetResult();
            }
            finally
            {
                ticket.CancelBeforeStart();
                fence.CompleteProducer();
                _ = GhUiThread.Dispatcher.InvokeAsync(Detach, CancellationToken.None).ContinueWith(
                    failed => { var observed = failed.Exception; }, CancellationToken.None,
                    System.Threading.Tasks.TaskContinuationOptions.OnlyOnFaulted,
                    System.Threading.Tasks.TaskScheduler.Default);
            }

            if (createdInstanceId == Guid.Empty)
            {
                if (ControlPipeProtocol.TryParseErrorResponse(createError, out _, out _))
                    throw new InvalidOperationException(createError);
                // 「文档正在解算」不是故障,是**忙** —— 另一个 run 恰好占着这块画布。
                // 报 ComponentCreationFailed 会让调用方以为环境坏了并放弃;实际它只需要稍后重试。
                // (2026-07-27 真机:两个并发 code-lane run 冷启动时必现,输的那个拿到误导性的码。)
                bool busy = createError.IndexOf("still solving", StringComparison.OrdinalIgnoreCase) >= 0
                    || createError.IndexOf("become idle", StringComparison.OrdinalIgnoreCase) >= 0;

                throw new InvalidOperationException(
                    ControlPipeProtocol.BuildErrorResponse(
                        busy ? ControlPipeProtocol.StatusTargetAiMoGHBusy : ControlPipeProtocol.StatusComponentCreationFailed,
                        string.IsNullOrWhiteSpace(createError)
                            ? "Unknown Grasshopper component creation failure."
                            : createError));
            }

            return createdInstanceId;
        }

        static void CreateComponentInDocument(
            GH_Document document, Guid componentGuid,
            ref Guid createdInstanceId, ref string createError)
        {
            // This is the UI mutation boundary, so recheck the actual canvas rather than the earlier
            // registration snapshot. A user may have inserted a work controller since that snapshot.
            if (componentGuid == AiMoComponentsHelper.AiMoComponentGuid)
            {
                var existing = document.Objects.OfType<AiMoComponent>().ToList();
                if (existing.Count == 1) { createdInstanceId = existing[0].InstanceGuid; return; }
                if (existing.Count > 1)
                {
                    createError = ControlPipeProtocol.BuildErrorResponse(
                        ControlPipeProtocol.StatusMultipleAiMoGHRegisteredInDocument,
                        string.Join(Environment.NewLine, existing.Select(c => c.InstanceGuid.ToString())));
                    return;
                }
            }
            if (!GhSolverStates.CanMutateNow(document))
            {
                createError = "Grasshopper document is still solving. Cannot create component.";
                return;
            }

            IGH_DocumentObject documentObject = Instances.ComponentServer.EmitObject(componentGuid);
            if (documentObject == null)
            {
                createError = $"Cannot emit Grasshopper component [{componentGuid}].";
                return;
            }

            documentObject.CreateAttributes();
            documentObject.Attributes.Pivot = GetCreatedComponentPivot(document);
            document.AddObject(documentObject, false, document.Objects.Count);
            createdInstanceId = documentObject.InstanceGuid;
        }

        Guid CreateWorkComponentInDocument(Guid targetDocumentId)
        {
            return CreateComponent(AiMoComponentsHelper.AiMoComponentGuid, targetDocumentId);
        }

        List<GrasshopperDocumentCandidate> GetOpenDocuments_NoLock()
        {
            Dictionary<Guid, GrasshopperDocumentCandidate> documents = new Dictionary<Guid, GrasshopperDocumentCandidate>();

            void registerDocument(GH_Document document, bool isActive)
            {
                if (document == null)
                {
                    return;
                }

                if (documents.TryGetValue(document.DocumentID, out GrasshopperDocumentCandidate candidate))
                {
                    candidate.IsActive = candidate.IsActive || isActive;
                    if (string.IsNullOrWhiteSpace(candidate.DocumentName))
                    {
                        candidate.DocumentName = document.DisplayName;
                    }
                    return;
                }

                documents[document.DocumentID] = new GrasshopperDocumentCandidate()
                {
                    DocumentId = document.DocumentID,
                    DocumentName = document.DisplayName,
                    IsActive = isActive,
                };
            }

            GhUiThread.Dispatcher.Invoke(() =>
            {
                GH_Document activeDocument = Instances.ActiveCanvas?.Document;
                GH_DocumentServer documentServer = Instances.DocumentServer;
                if (documentServer != null)
                {
                    for (int i = 0; i < documentServer.DocumentCount; i++)
                        registerDocument(documentServer[i], ReferenceEquals(documentServer[i], activeDocument));
                }
            });

            return documents.Values.ToList();
        }

        static bool IsReady(ResolutionResult resolution)
        {
            return string.Equals(resolution.StatusCode, ControlPipeProtocol.StatusReady, StringComparison.Ordinal);
        }

        static ResolutionResult Failure(string code, string detail = "")
        {
            return new ResolutionResult()
            {
                StatusCode = code,
                Detail = detail,
            };
        }

        static ResolutionResult Ready(RunnerRegistration registration, string detail)
        {
            return new ResolutionResult()
            {
                StatusCode = ControlPipeProtocol.StatusReady,
                Detail = detail,
                Registration = registration,
            };
        }

        /// <summary>
        /// 新工作组件的落点:既有对象包围盒的右侧、顶对齐;空画布放默认位。
        /// 旧实现把它放在「锚点」(多半是自动插入的系统状态电池)旁边 —— 状态电池 2026-09-03 退役后没有锚点了,
        /// 规则本身也不该依赖画布上有 AiMo 的对象。计算在 <see cref="ComponentPlacement"/>(纯函数,Linux 可测)。
        /// </summary>
        static PointF GetCreatedComponentPivot(GH_Document document)
        {
            var bounds = new List<(float Left, float Top, float Right, float Bottom)>();
            if (document != null)
            {
                foreach (IGH_DocumentObject item in document.Objects)
                {
                    if (!(item.Attributes?.IsTopLevel ?? false)) continue;
                    RectangleF b = item.Attributes.Bounds;
                    bounds.Add((b.Left, b.Top, b.Right, b.Bottom));
                }
            }
            (float x, float y) = ComponentPlacement.NextFreeSlot(bounds);
            return new PointF(x, y);
        }

        GH_Document FindOpenDocument(Guid documentId)
        {
            GH_Document activeDocument = Instances.ActiveCanvas?.Document;
            if (activeDocument != null && activeDocument.DocumentID == documentId)
            {
                return activeDocument;
            }

            GH_DocumentServer documentServer = Instances.DocumentServer;
            if (documentServer == null)
            {
                return null;
            }

            for (int i = 0; i < documentServer.DocumentCount; i++)
            {
                GH_Document document = documentServer[i];
                if (document != null && document.DocumentID == documentId)
                {
                    return document;
                }
            }

            return null;
        }


        public bool TryGetSessionTargetInfo(string pipeName, out SkillRunTargetInfo targetInfo)
        {
            lock (SyncRoot)
            {
                return sessionTargetInfos.TryGetValue(pipeName, out targetInfo);
            }
        }

        void OnPipeDisconnected(PipeServer pipeServer)
        {
            ReleaseSession(pipeServer);
        }

        /// <summary>幂等释放一个会话。lease 归 run 所有(见 <see cref="ExecuteSkillRun"/>),断管只需摘掉会话。</summary>
        void ReleaseSession(PipeServer pipeServer)
        {
            lock (SyncRoot)
            {
                UntrackSession(pipeServer);
                sessionTargetInfos.Remove(pipeServer.CurrentServerName);
            }
        }

        /// <summary>关文档 / 删组件:强制释放该目标键上仍在飞的 lease,否则该键被永久占用。</summary>
        void ReleaseLeaseForKey_NoLock(TargetKey key)
        {
            leases.ReleaseKey(key);
        }
    }
}
