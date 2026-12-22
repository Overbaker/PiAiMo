// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO;
using System.IO.Pipes;
using AiMo.Common.Execution;
using AiMo.Common.Session;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;

namespace AiMo.Compile.Connect
{
    /// <summary>控制管道建会话/恢复会话的结果:会话管道名 + 会话身份 + 已解析的目标元数据。</summary>
    public readonly record struct ControlSessionHandle(
        string SessionPipeName, ControlSessionId ControlSessionId, SkillRunTargetInfo? TargetInfo);

    /// <summary>
    /// 控制管道客户端(v2 JSON 帧)。只负责「要一个会话管道 + 拿回目标元数据」「查状态」「取消」。
    ///
    /// **全异步且全程接受令牌**:同步构造器在常驻进程里是死路 —— 连接阶段最长会占住派发线程 3 秒,
    /// 而调用方的取消在这段时间里完全无效。内部超时仍然收敛到既有稳定码
    /// (<see cref="ControlPipeProtocol.StatusControlPipeUnavailable"/> / <see cref="ControlPipeProtocol.StatusControlPipeBusy"/>),
    /// 调用方主动取消则抛 <see cref="OperationCanceledException"/> —— 两者是不同的事,不该收敛成同一个。
    /// </summary>
    public sealed class ControlPipeClient : IAsyncDisposable, IDisposable
    {
        public const int ConnectTimeoutMilliseconds = 3000;

        /// <summary>
        /// 单次请求/响应的上限。管道流不支持 ReadTimeout,所以必须自己设界 ——
        /// 否则服务端只要停住(哪怕是等一个模态框),客户端就永久挂着,调用方只能等到整体超时。
        /// </summary>
        public const int ExchangeTimeoutMilliseconds = 30_000;

        readonly NamedPipeClientStream client;

        ControlPipeClient(NamedPipeClientStream client, string pipeName)
        {
            this.client = client;
            PipeName = pipeName;
        }

        public string PipeName { get; }

        /// <summary>
        /// 连接到**一个具体的宿主实例**。v3 起没有"按用户作用域的宿主端点"可连 ——
        /// 那个名字下多个进程一起监听,落到哪个由 Windows 决定。
        /// </summary>
        public static Task<ControlPipeClient> ConnectAsync(HostEndpoint endpoint, CancellationToken cancellationToken)
        {
            return ConnectAsync(endpoint.PipeNameForCurrentUser(), cancellationToken);
        }

        public static async Task<ControlPipeClient> ConnectAsync(string pipeName, CancellationToken cancellationToken)
        {
            var client = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            linked.CancelAfter(ConnectTimeoutMilliseconds);
            try
            {
                await client.ConnectAsync(linked.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                // 内部超时。管道对象存在却连不上 = 服务端在,但实例全忙;对象不存在 = 服务端根本没监听。
                await client.DisposeAsync().ConfigureAwait(false);
                throw Unavailable(
                    ControlPipeProbe.Exists(pipeName)
                        ? ControlPipeProtocol.StatusControlPipeBusy
                        : ControlPipeProtocol.StatusControlPipeUnavailable,
                    pipeName);
            }
            catch
            {
                await client.DisposeAsync().ConfigureAwait(false);
                throw;
            }
            return new ControlPipeClient(client, pipeName);
        }

        /// <summary>建会话。失败时以「已成型的错误响应」作为异常消息抛出,稳定码原样保留到上层。</summary>
        public async Task<ControlSessionHandle> CreateSessionAsync(
            Guid targetInstanceId,
            Guid targetDocumentId,
            string targetDocumentName,
            Guid runId,
            string agentId,
            string conversationId,
            TargetScope scope,
            Guid targetRhinoDocumentId,
            CancellationToken cancellationToken)
        {
            string response = await ExchangeAsync(
                ControlPipeProtocol.BuildCreateSessionRequest(
                    targetInstanceId, targetDocumentId, targetDocumentName, runId, agentId, conversationId, scope,
                    targetRhinoDocumentId),
                cancellationToken).ConfigureAwait(false);
            return ParseSession(response);
        }

        /// <summary>按已持久化的绑定恢复会话。目标必须仍然存在并通过重验证,否则以稳定码失败。</summary>
        public async Task<ControlSessionHandle> ResumeSessionAsync(
            string controlSessionId, string agentId, CancellationToken cancellationToken)
        {
            string response = await ExchangeAsync(
                ControlPipeProtocol.BuildResumeSessionRequest(controlSessionId, agentId),
                cancellationToken).ConfigureAwait(false);
            return ParseSession(response);
        }

        public Task<string> GetStatusAsync(
            Guid targetInstanceId,
            Guid targetDocumentId,
            string targetDocumentName,
            CancellationToken cancellationToken)
        {
            return ExchangeAsync(
                ControlPipeProtocol.BuildStatusRequest(targetInstanceId, targetDocumentId, targetDocumentName),
                cancellationToken);
        }

        /// <summary>
        /// 问一次"你是谁"。发现流程用它把一个端点名对应到一个具体进程 ——
        /// 复用既有的 <c>Status</c> 动词而不新增一个,少一个要在两侧对齐的东西。
        /// 宿主不带自述(旧版本或非 AiMo 的同名管道)时返回 null。
        /// </summary>
        public async Task<AiMo.Common.Router.HostInstanceDescriptor?> GetInstanceAsync(
            CancellationToken cancellationToken)
        {
            string response = await ExchangeAsync(
                ControlPipeProtocol.BuildStatusRequest(Guid.Empty, Guid.Empty, ""), cancellationToken)
                .ConfigureAwait(false);

            return ControlPipeProtocol.TryParseInstanceStatusResponse(
                response, out AiMo.Common.Router.HostInstanceDescriptor? instance)
                ? instance
                : null;
        }

        /// <summary>
        /// 向宿主发一次取消。返回宿主给的稳定码(<see cref="SkillErrorCodes.CancelAccepted"/> /
        /// <see cref="SkillErrorCodes.RunNotFound"/>)。
        ///
        /// 这条链路先前**根本不存在** —— 协议里有 <c>CancelRun</c> 动词、两个插件都有处理分支,
        /// 但客户端从来没有一个方法去发它,于是取消永远停在 router 一侧,宿主继续跑到底。
        /// </summary>
        public async Task<string> CancelRunAsync(Guid runId, CancellationToken cancellationToken)
        {
            string response = await ExchangeAsync(
                ControlPipeProtocol.BuildCancelRunRequest(runId), cancellationToken).ConfigureAwait(false);
            if (ControlPipeProtocol.TryParseStatusResponse(response, out string code, out _))
            {
                return code;
            }
            throw new IOException(response);
        }

        public async Task<string> ExchangeAsync(string request, CancellationToken cancellationToken)
        {
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            linked.CancelAfter(ExchangeTimeoutMilliseconds);
            try
            {
                await PipeFraming.WriteAsync(client, request, linked.Token).ConfigureAwait(false);
                return await PipeFraming.ReadAsync(client, linked.Token).ConfigureAwait(false)
                    ?? throw Unavailable(ControlPipeProtocol.StatusControlPipeUnavailable, PipeName);
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                // 连上了但不回话 —— 与"没连上"是两种故障,但对调用方是同一件事:控制管道用不了。
                throw Unavailable(
                    ControlPipeProtocol.StatusControlPipeUnavailable,
                    $"No control-pipe response within {ExchangeTimeoutMilliseconds / 1000}s.");
            }
        }

        static ControlSessionHandle ParseSession(string response)
        {
            if (ControlPipeProtocol.TryParseSessionResponse(
                    response, out string pipeName, out SkillRunTargetInfo? targetInfo,
                    out string controlSessionId))
            {
                // 线上保持字符串；跨过协议边界后立即恢复领域类型，后续绑定键不再传播裸字符串。
                return new ControlSessionHandle(pipeName, new ControlSessionId(controlSessionId), targetInfo);
            }

            // 宿主给了成型的错误帧就原样上抛,稳定码一路保留到调用方。
            if (ControlPipeProtocol.TryParseErrorResponse(response, out _, out _))
            {
                throw new IOException(response);
            }

            // 既不是合法会话响应、也不是错误帧 —— 那是**协议不兼容**(典型:旧宿主的成功响应里没有
            // `ControlSessionId`),不是"连不上"。把这条裸响应抛上去会被翻译成 `ControlPipeUnavailable`,
            // 那读起来像"插件没装 / 宿主没起",会把调用方引去查环境 —— 而它该做的是升级宿主。
            throw new IOException(ControlPipeProtocol.BuildErrorResponse(
                SkillErrorCodes.HostProtocolViolation, response));
        }

        static IOException Unavailable(string code, string detail) =>
            new IOException(ControlPipeProtocol.BuildErrorResponse(code, detail));

        public void Dispose()
        {
            client.Dispose();
        }

        public ValueTask DisposeAsync()
        {
            return client.DisposeAsync();
        }
    }
}
