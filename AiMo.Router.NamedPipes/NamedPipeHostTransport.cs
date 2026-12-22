// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Collections.Immutable;
using System.IO;
using AiMo.Common.Execution;
using AiMo.Common.Session;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Router.Core;
using AiMo.Router.Core.Abstractions;
using AiMo.Compile.Connect;

namespace AiMo.Router.NamedPipes
{
    /// <summary>
    /// 第二跳的命名管道实现。**第二跳协议与插件侧零改动** —— 这里只是把既有的
    /// <see cref="ControlPipeClient"/> / <see cref="ExecutionPipeClient"/> 接到核心的抽象上。
    ///
    /// 它还承担一件核心做不到的事:把宿主经异常消息捎回来的**已成型错误帧**解析成
    /// <see cref="HostFaultException"/>。稳定码不该以「一段 JSON 塞进 Exception.Message」的形式
    /// 穿过核心 —— 那样核心就得会读线上的帧格式,而核心与传输无关正是整次重构的目的。
    /// </summary>
    public sealed class NamedPipeHostTransport : IHostTransport
    {
        const int SessionConnectTimeoutMilliseconds = 10_000;

        public async Task<IHostControlSession> BeginSessionAsync(
            HostSessionRequest request, CancellationToken cancellationToken)
        {
            ArgumentNullException.ThrowIfNull(request);

            ControlSessionHandle handle;
            try
            {
                await using ControlPipeClient control = await ControlPipeClient
                    .ConnectAsync(request.Endpoint, cancellationToken).ConfigureAwait(false);
                if (request.TargetHandle is TargetHandle targetHandle)
                {
                    handle = await control.ResumeSessionAsync(
                        targetHandle.Session, request.AgentId, cancellationToken).ConfigureAwait(false);
                }
                else
                {
                    handle = await control.CreateSessionAsync(
                        request.TargetInstanceId,
                        request.TargetDocumentId,
                        request.TargetDocumentName,
                        request.RunId,
                        request.AgentId,
                        request.ConversationId,
                        request.Scope,
                        request.TargetRhinoDocumentId,
                        cancellationToken).ConfigureAwait(false);
                }
            }
            catch (IOException ex) when (TryStableCode(ex, out string code, out string detail))
            {
                // v3 的端点恒是实例作用域的,所以"连不上控制管道"只可能是**这个实例**不在了 ——
                // 通用的 ControlPipeUnavailable 读起来像"插件没装/宿主没起",会把调用方引去查环境,
                // 而它真正该做的是重新发现一次。
                //
                // 分不出"从未存在"与"曾经在、现在走了":那需要 router 记住发现过什么,
                // 而它刻意不留跨请求状态。两者对调用方的处置也相同,故合并为 HostInstanceGone。
                throw code == SkillErrorCodes.ControlPipeUnavailable
                    ? new HostFaultException(SkillErrorCodes.HostInstanceGone, detail)
                    : new HostFaultException(code, detail);
            }

            // 到这里控制会话已经真实存在。先把 typed 上下文交给 Router；执行管道若随后连接失败，
            // Router 仍已拿到足以回传的 handle，不会把可 resume 的会话伪装成“从未建立”。
            return new NamedPipeControlSession(handle);
        }

        public async Task<CancelRunOutcome> CancelRunAsync(
            HostEndpoint endpoint, Guid runId, CancellationToken cancellationToken)
        {
            // **新建连接**:正在执行的那条会话此刻正被占着读终态帧,借它发取消只会排在终态后面。
            // 连的必须是**执行所在的那个实例** —— 否则取消会安静地发到另一个进程去。
            await using ControlPipeClient control = await ControlPipeClient
                .ConnectAsync(endpoint, cancellationToken).ConfigureAwait(false);
            string code = await control.CancelRunAsync(runId, cancellationToken).ConfigureAwait(false);
            return code == SkillErrorCodes.CancelAccepted ? CancelRunOutcome.Accepted : CancelRunOutcome.NotFound;
        }

        public async Task<HostReachability> ProbeAsync(HostEndpoint endpoint, CancellationToken cancellationToken)
        {
            string pipeName = endpoint.PipeNameForCurrentUser();
            if (!ControlPipeProbe.Exists(pipeName))
            {
                // 管道对象都没了 —— 宿主进程不在了。它是正常退出还是崩溃,线上没有任何痕迹可分。
                return HostReachability.Absent;
            }

            try
            {
                await using ControlPipeClient control = await ControlPipeClient
                    .ConnectAsync(pipeName, cancellationToken).ConfigureAwait(false);
                await control.GetStatusAsync(Guid.Empty, Guid.Empty, "", cancellationToken).ConfigureAwait(false);
                return HostReachability.Responsive;
            }
            catch (Exception)
            {
                // 端点在却连不上/不回话 —— 进程还活着,只是已经不响应了。
                return HostReachability.Unresponsive;
            }
        }

        public async Task<LaneDescription> DescribeLaneAsync(
            HostEndpoint endpoint, string lane, CancellationToken cancellationToken)
        {
            string pipeName = endpoint.PipeNameForCurrentUser();
            if (!ControlPipeProbe.Exists(pipeName))
                return LaneDescription.Failed(SkillErrorCodes.HostInstanceGone, "The host endpoint is not listening.");
            string response;
            try
            {
                await using ControlPipeClient control = await ControlPipeClient
                    .ConnectAsync(pipeName, cancellationToken).ConfigureAwait(false);
                response = await control.ExchangeAsync(
                    ControlPipeProtocol.BuildDescribeLaneRequest(lane), cancellationToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex)
            {
                return LaneDescription.Failed(SkillErrorCodes.HostUnresponsive, ex.Message);
            }
            return InterpretDescribeLane(response);
        }

        /// <summary>Host reply → lane description. An older host rejects the verb as unknown: that is a version gap, not a fault.</summary>
        internal static LaneDescription InterpretDescribeLane(string response)
        {
            if (ControlPipeProtocol.TryParseDescribeLaneResponse(response, out AiMo.Common.Operations.CapabilityCatalog? catalog))
                return LaneDescription.Of(catalog!);
            if (ControlPipeProtocol.TryParseErrorResponse(response, out string code, out string detail))
            {
                return code == ControlPipeProtocol.StatusUnknownRequest
                    ? LaneDescription.Failed(SkillErrorCodes.HostVersionUnsupported, "This host predates DescribeLane; use the describe_capabilities operation.")
                    : LaneDescription.Failed(code, detail);
            }
            return LaneDescription.Failed(SkillErrorCodes.HostProtocolViolation, "Malformed DescribeLane reply.");
        }

        /// <summary>宿主把稳定码包在一个已成型的错误帧里当异常消息抛。解析出来,不要转写。</summary>
        internal static bool TryStableCode(Exception exception, out string code, out string detail) =>
            ControlPipeProtocol.TryParseErrorResponse(exception.Message ?? "", out code, out detail);

        sealed class NamedPipeControlSession : IHostControlSession
        {
            readonly ControlSessionHandle handle;

            internal NamedPipeControlSession(ControlSessionHandle handle) => this.handle = handle;

            public ControlSessionId ControlSessionId => handle.ControlSessionId;

            public SkillRunTargetInfo? ResolvedTarget => handle.TargetInfo;

            public async Task<IHostExecutionSession> ConnectExecutionAsync(CancellationToken cancellationToken)
            {
                ExecutionPipeClient session = await ExecutionPipeClient
                    .ConnectAsync(handle.SessionPipeName, SessionConnectTimeoutMilliseconds, cancellationToken)
                    .ConfigureAwait(false);
                return new NamedPipeHostSession(session, handle.ControlSessionId, handle.TargetInfo);
            }
        }

        sealed class NamedPipeHostSession : IHostExecutionSession
        {
            readonly ExecutionPipeClient session;

            internal NamedPipeHostSession(
                ExecutionPipeClient session, ControlSessionId controlSessionId, SkillRunTargetInfo? resolvedTarget)
            {
                this.session = session;
                ControlSessionId = controlSessionId;
                ResolvedTarget = resolvedTarget;
            }

            public ControlSessionId ControlSessionId { get; }

            public SkillRunTargetInfo? ResolvedTarget { get; }

            public async Task<HostDescriptor> HandshakeAsync(CancellationToken cancellationToken)
            {
                HostInfo host = await session.HandshakeAsync(cancellationToken).ConfigureAwait(false);
                return new HostDescriptor(
                    host.Version, host.AssemblyPaths.ToImmutableArray(), host.Target,
                    host.CoreAssemblyPaths.ToImmutableArray(), host.Runtime);
            }

            public Task<ExecutionReport> ExecuteAsync(
                ExecutionRequest request, Action<string> onPrint, CancellationToken cancellationToken) =>
                session.ExecuteAsync(request, onPrint, cancellationToken);

            public ValueTask DisposeAsync() => session.DisposeAsync();
        }
    }
}
