// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Core.Pipeline;
using AiMo.Common.Abstractions;
using AiMo.Rhino.Main;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Common.Execution;
using AiMo.Common.Router;
using AiMo.Common.Session;
using Rhino;
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;

namespace AiMo.Rhino.Pipeline
{
    class SessionHost : SessionHostBase
    {
        static readonly Lazy<SessionHost> lazy = new Lazy<SessionHost>(() => new SessionHost());
        readonly RhinoBridgeInfo bridgeInfo;
        // 单写:所有 session 共享同一串行队列(并行度恒 =1)。**executor 不是共享的** —— 每次执行现造一个
        // (task 3.1b/8.2);跨 run 复用的程序集快照/预览器/命令回调归 scriptHost。
        readonly RhinoExecutionQueue executionQueue;
        readonly RhinoRunRegistry runRegistry;
        readonly RhinoScriptHost scriptHost;

        protected override ControlPipeServerBase CreateControlPipeServer() => new ControlPipeServer(this);

        protected override void OnStarted() => RhinoApp.Closing += RhinoApp_Closing;

        protected override void OnDisposing() => RhinoApp.Closing -= RhinoApp_Closing;

        SessionHost()
        {
            bridgeInfo = new RhinoBridgeInfo();
            runRegistry = new RhinoRunRegistry();
            executionQueue = new RhinoExecutionQueue();
            scriptHost = new RhinoScriptHost(runRegistry);
        }

        /// <summary>
        /// 会话绑定存储。**进程内**,只存目标与会话 id —— handle 是进程绑定的,
        /// 落盘保留到宿主重启之后不产生任何可用能力。
        ///
        /// **立即初始化,不再延迟**:延迟的唯一理由是构造它需要插件设置就绪,而那份依赖已随落盘一并删除。
        /// 留着 `??=` 则是新的危险 —— 存储现在**自己持有状态**,四条监听线程并发首次命中会造出两个实例,
        /// 各存各的绑定;落败那一份里的绑定当场蒸发,而它的 handle 已经交给调用方了。
        /// </summary>
        readonly SessionBindingStore bindings = new SessionBindingStore();

        public static SessionHost Instance => lazy.Value;
        /// <summary>
        /// 建会话。<paramref name="agentId"/> 非空时,顺带把「该 agent 上次工作在哪个文档」记进绑定(块F),
        /// 供之后 <see cref="ResumeSession"/> 使用;<paramref name="conversationId"/> 只随绑定记账作归属,
        /// 仅追踪不锁定 —— 不参与建会话、队列或 resume 的任何判定。
        /// </summary>
        public string CreateSession(
            out SkillRunTargetInfo targetInfo,
            out ControlSessionId controlSessionId,
            Guid requestedDocumentId = default,
            string requestedDocumentName = "",
            string agentId = "",
            string conversationId = "",
            TargetScope requestedScope = TargetScope.RhinoDocument)
        {
            EnsureStarted();

            // scope 必须属于 Rhino 这一族(缺陷 4.10)。此前它**根本没传到这里**,于是一个写着
            // GhDocument/GhComponent 的请求会被当成普通 Rhino 会话照常建起来,调用方拿到一个
            // 语义与自己所求不同的会话却收不到任何提示。判死而不是静默改档。
            if (requestedScope == TargetScope.GhDocument || requestedScope == TargetScope.GhComponent)
            {
                throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                    ControlPipeProtocol.StatusUnknownRequest,
                    $"A Rhino session cannot take the {requestedScope} scope; that scope names a Grasshopper target."));
            }

            // Host scope binds no document (host-integration 9.6 / I1): its operations (load_grasshopper) touch none,
            // and capturing the focused document would both fail when no document is open and freeze an identity
            // the run never uses. A Host request that names a document is refused rather than reinterpreted.
            if (requestedScope == TargetScope.Host)
            {
                if (requestedDocumentId != Guid.Empty || !string.IsNullOrEmpty(requestedDocumentName))
                {
                    throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                        ControlPipeProtocol.StatusUnknownRequest,
                        "A Host-scope Rhino session names no document; use the RhinoDocument scope to target one."));
                }
                targetInfo = new SkillRunTargetInfo { DisplayTag = TargetScope.Host.ToString() };
                controlSessionId = ControlSessionId.New();
                if (!string.IsNullOrEmpty(agentId))
                {
                    bindings.Upsert(
                        controlSessionId, agentId, conversationId,
                        HostInstanceIdentity.Current, requestedScope, TargetRef.From(targetInfo));
                }
                return StartSession(targetInfo, requestedScope);
            }

            // 会话创建即固定目标文档:此后该会话的每次执行都按这个运行时身份校验,命中才跑、漂移即拒。
            //
            // **目标从哪来由请求决定,不再一律捕获活动文档。** 请求指名了文档却解析不到时,
            // 这里 fail-closed —— 回落活动文档会让一次 run 安静地改错文档,而调用方无从察觉。
            RhinoSessionTargetSource source =
                RhinoDocumentResolver.ChooseSessionTarget(requestedDocumentId, requestedDocumentName);

            Guid targetDocumentId = Guid.Empty;
            string documentName = "";
            string documentPath = "";
            bool ambiguousName = false;

            RhinoUiThread.Dispatcher.Invoke(new Action(() =>
            {
                var documents = new RhinoDocumentSource();
                RhinoDoc target = null;

                switch (source)
                {
                    case RhinoSessionTargetSource.RequestedId:
                        target = documents.Find(requestedDocumentId);
                        break;

                    case RhinoSessionTargetSource.RequestedName:
                        target = documents.FindByName(requestedDocumentName, out ambiguousName);
                        break;

                    default:
                        targetDocumentId = documents.CaptureSessionTargetDocument(out target);
                        break;
                }

                if (target != null)
                {
                    if (targetDocumentId == Guid.Empty)
                    {
                        targetDocumentId = RhinoDocumentIdentityMap.Shared.IdFor(target.RuntimeSerialNumber);
                    }
                    documentName = target.Name ?? "";
                    documentPath = target.Path ?? "";
                }
            }));

            if (ambiguousName)
            {
                throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                    ControlPipeProtocol.StatusAmbiguousTargetDocumentName, requestedDocumentName));
            }

            // 没有文档可对齐就别建会话:否则会话建成功、拉起编辑器、直到第一次执行才以 TargetInfoMissing
            // 失败,用户要等一整轮才知道「压根没开文档」。在构造 PipeServer 之前就以稳定码拒绝(task 8.1h)。
            if (targetDocumentId == Guid.Empty)
            {
                throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                    ControlPipeProtocol.StatusTargetDocumentNotFound,
                    source == RhinoSessionTargetSource.FocusedDocument
                        ? "No open Rhino document to target."
                        : $"Requested Rhino document is not open: {requestedDocumentName}{requestedDocumentId}"));
            }

            targetInfo = new SkillRunTargetInfo
            {
                RhinoDocumentId = targetDocumentId,
                DocumentName = documentName,
                DocumentPath = documentPath,
            };
            // SessionHost 可同时承载多个 PipeServer；id 因而随本次会话铸造，不能放在宿主单例上。
            controlSessionId = ControlSessionId.New();
            // 绑定的键就是这个会话 id。**不再要求文档路径** —— 绑定活在进程内,运行期身份就够用,
            // 于是从未保存过的文档现在也能取得绑定与 handle(旧实现在这里把它们整个挡在外面)。
            if (!string.IsNullOrEmpty(agentId))
            {
                // 记请求给的 scope,不再硬编码 —— 硬编码等于让 resume 永远重建成 RhinoDocument,
                // 而绑定里存的层级正是 resume 用来重建同一层级会话的依据。
                bindings.Upsert(
                    controlSessionId, agentId, conversationId,
                    HostInstanceIdentity.Current, requestedScope, TargetRef.From(targetInfo));
            }
            return StartSession(targetInfo, requestedScope);
        }

        /// <summary>
        /// 按持久绑定恢复会话。**只恢复绑定,不恢复 AI 上下文**;目标必须仍然打开并通过重验证,
        /// 否则以稳定码失败 —— **绝不自动绑当前活动文档**(那正是被删掉的静默漂移)。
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
                // 三种成因都归 TargetHandleExpired:调用方该做的都是重新发现并重建会话。
                // 早先这里报 TargetDocumentNotFound —— 那会把它引去核对文档 id,而问题根本不在文档上。
                throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                    ControlPipeProtocol.StatusTargetHandleExpired,
                    lookup == SessionBindingLookup.AmbiguousPrefix
                        ? "The handle's session prefix matches more than one binding."
                        : "No stored binding for this control session."));
            }


            // A Host-scope binding has no document to find again (host-integration 9.6).
            if (binding.Scope == TargetScope.Host)
            {
                targetInfo = new SkillRunTargetInfo { DisplayTag = TargetScope.Host.ToString() };
                controlSessionId = binding.ControlSessionId;
                bindings.Upsert(
                    controlSessionId, agentId, binding.ConversationId,
                    HostInstanceIdentity.Current, binding.Scope, TargetRef.From(targetInfo));
                return StartSession(targetInfo, binding.Scope);
            }

            // 按**运行期身份**找回文档,不再按磁盘路径。绑定既然只活在进程内,运行期身份在它的整个
            // 生命期里都有效;而按路径找会漏掉未保存的文档,也会在同路径被重新打开时认下另一份文档。
            Guid boundDocumentId = binding.LastTarget.RhinoDocumentId;
            Guid runtimeId = Guid.Empty;
            string documentName = "";
            string documentPath = "";
            RhinoUiThread.Dispatcher.Invoke(new Action(() =>
            {
                RhinoDoc doc = new RhinoDocumentSource().Find(boundDocumentId);
                if (doc != null)
                {
                    runtimeId = boundDocumentId;
                    documentName = doc.Name ?? "";
                    documentPath = doc.Path ?? "";
                }
            }));

            if (runtimeId == Guid.Empty)
            {
                // 绑定还在、文档已经关了 —— 按失效规则这也是 handle 过期,**绝不回落到别的文档**。
                throw new InvalidOperationException(ControlPipeProtocol.BuildErrorResponse(
                    ControlPipeProtocol.StatusTargetHandleExpired, boundDocumentId.ToString()));
            }

            targetInfo = new SkillRunTargetInfo
            {
                RhinoDocumentId = runtimeId,
                DocumentName = documentName,
                DocumentPath = documentPath,
            };
            // Resume 延续的是**绑定里存的那个完整身份**,不是请求里那个值。
            // target handle 只携带 32 位 id 的前 8 位,拿它回写就会把存储里的完整 id 永久截断 ——
            // 此后带完整 id 来的调用方再也精确命中不了,而"用短形式查一次"就悄悄改写了那条精确路径。
            // 请求里的值只用于**查找**,绝不成为新的存储身份。
            controlSessionId = binding.ControlSessionId;
            bindings.Upsert(
                controlSessionId, agentId, binding.ConversationId,
                HostInstanceIdentity.Current, binding.Scope, TargetRef.From(targetInfo));
            return StartSession(targetInfo, binding.Scope);
        }

        string StartSession(SkillRunTargetInfo targetInfo, TargetScope scope)
        {
            targetInfo.TargetGeneration = RhinoDocumentIdentityMap.Shared.TryGetRuntimeSerialNumber(targetInfo.RhinoDocumentId, out uint serial)
                ? Operations.RhinoTargetGenerations.Current(serial) : 1;
            PipeServer pipeServer = new PipeServer(this, bridgeInfo, targetInfo, scope);
            pipeServer.Disconnected += OnPipeDisconnected;
            lock (SyncRoot)
            {
                TrackSession(pipeServer);
            }
            pipeServer.StartServer();
            return pipeServer.CurrentServerName;
        }
        public Task<ExecutionReport> EnqueueSkillRunAsync(ExecutionRequest request, IDebugPrinter printer, CancellationToken cancellationToken)
        {
            bool undoPerRun = !string.Equals(request.UndoPolicy, UndoPolicies.None, StringComparison.Ordinal);
            return executionQueue.EnqueueAsync(ct =>
            {
                runRegistry.Begin(new RhinoRunSession(request.RunId, printer, undoPerRun));
                try
                {
                    // 每次执行一个新 executor(specs/target-session:每 run 独立 RunContext/Executor/报告对象)。
                    return new RhinoExecutor(scriptHost, runRegistry).ExecuteAsync(request, ct);
                }
                finally
                {
                    runRegistry.End(request.RunId);
                }
            }, cancellationToken);
        }

        /// <summary>Rhino 命令回调:在给定文档上运行当前 run(或无 current 时交互式 LinkSelect 重跑)。</summary>
        public bool RunCurrentCommand(RhinoDoc doc)
        {
            return scriptHost.RunCurrent(doc);
        }

        public string GetStatus()
        {
            EnsureStarted();
            return ControlPipeProtocol.BuildStatusResponse(ControlPipeProtocol.StatusReady, "Rhino session host is listening.");
        }

        /// <summary>
        /// 本进程的自述,供发现流程把一个端点名对应到一个具体 Rhino。
        ///
        /// 文档表**必须在 UI 线程读**:`RhinoDoc.OpenDocuments` 有线程亲和性,在管道线程上碰它
        /// 是未定义行为。给 id、显示名与世代；**已保存**的文档另给绝对路径（2026-09-24 用户决定，路径引用资源的来源），未保存的不给。
        /// </summary>
        public HostInstanceDescriptor DescribeInstance()
        {
            // UI 线程观测**先于**本次探测自己的 UI 往返取样(12.2):取在之后,「上次跑完」恒≈0,说明不了任何事。
            var uiThread = new HostLaneDescriptor();
            RhinoUiThread.Activity.ApplyTo(uiThread);

            var documents = new List<HostDocumentDescriptor>();
            RhinoUiThread.Dispatcher.Invoke(new Action(() =>
            {
                foreach (RhinoDoc doc in RhinoDoc.OpenDocuments())
                {
                    documents.Add(new HostDocumentDescriptor
                    {
                        DocumentId = RhinoDocumentIdentityMap.Shared.IdFor(doc.RuntimeSerialNumber),
                        DisplayName = doc.Name ?? "",
                        // 在已有的 UI 线程 Invoke 里顺带读一次，不为它多开一次往返。
                        // 没被推进过的文档读到 1（世代自 1 起），这是它真实的当前世代，
                        // 与「本宿主不上报」的哨兵 0 是两件事。
                        TargetGeneration = Operations.RhinoTargetGenerations.Current(doc.RuntimeSerialNumber),
                        // 只有已保存的文档才有路径（design-workflow 8.4 路径来源方案①）；未保存时 Path 为空，不上报。
                        FilePath = HostDocumentDescriptor.SavedFilePath(doc.Path),
                        // 同一次 UI 线程回调内只读未保存状态，不改标志、不推进世代。
                        Modified = doc.Modified,
                    });
                }
            }));

            HostInstanceDescriptor self = HostInstanceReport.ForCurrentProcess(
                ControlTarget.Rhino, RhinoApp.Version?.ToString() ?? "", documents);
            foreach (HostLaneDescriptor lane in self.Lanes)
            {
                if (lane.Name != HostLaneNames.Rhino) continue;
                lane.UiThreadLastRanMs = uiThread.UiThreadLastRanMs;
                lane.UiThreadWaitingMs = uiThread.UiThreadWaitingMs;
                lane.UiThreadBusyMs = uiThread.UiThreadBusyMs;
            }
            return self;
        }

        /// <summary>
        /// 交互式编辑器的可执行路径。**找不到返回空串**,调用方据此判定而不是让 Process.Start 抛。
        ///
        /// 解析交给 <see cref="AiMo.Core.Hosting.EditorLocator"/> 与 GH 侧共用:
        /// 先前这里和 <c>RhinoPluginLocator</c> 各拼一份,于是 M5 改名只改到了 GH 那份 ——
        /// 这里一直停在 <c>AiMoWindows.Wpf.exe</c>,而两处的目录层级又同时错了一层。
        /// </summary>
        public string GetAiMoEditorExePath()
        {
            string rhpFolder = new FileInfo(Assembly.GetAssembly(typeof(PipeServer)).Location).Directory.FullName;
            return AiMo.Common.Paths.DeploymentLayout.LocateEditor(rhpFolder);
        }


        void OnPipeDisconnected(PipeServer pipeServer)
        {
            lock (SyncRoot)
            {
                UntrackSession(pipeServer);
            }
        }

        void RhinoApp_Closing(object sender, EventArgs e)
        {
            Dispose();
        }
    }
}
