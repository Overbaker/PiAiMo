// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;

namespace AiMo.Compile.Connect
{
    /// <summary>
    /// 编辑器持有的宿主会话:一条已握手的会话管道 + 宿主元信息。
    /// 取代旧的 <c>PipeClient</c> + <c>PipeExecutor</c> + <c>AppBridgeInfo</c> 三件套 ——
    /// 执行经 v2 <see cref="ExecutionRequest"/> 直接换回不可变 <see cref="ExecutionReport"/>,
    /// 不再有 <c>LastExecutionReport</c>/<c>RunCommandError</c>/<c>RunCommandTime</c> 这类可变游离状态。
    /// </summary>
    public sealed class HostSession : IDisposable
    {
        const int ConnectTimeoutMilliseconds = 10_000;

        readonly ExecutionPipeClient pipe;

        HostSession(ExecutionPipeClient pipe, HostInfo host)
        {
            this.pipe = pipe;
            HostVersion = host.Version;
            HostAssemblyPaths = host.AssemblyPaths;
            HostCoreAssemblyPaths = host.CoreAssemblyPaths;
            HostRuntime = host.Runtime;
            Target = host.Target;
        }

        public string HostVersion { get; }
        public string[] HostAssemblyPaths { get; }

        /// <summary>宿主那一代的核心 BCL 引用集。空 = 旧宿主没报,见 <see cref="HostRuntime"/>。</summary>
        public string[] HostCoreAssemblyPaths { get; }

        /// <summary>宿主运行时代次。编译方据它决定用谁的核心引用集。</summary>
        public AiMo.Common.Execution.HostRuntimeFlavor HostRuntime { get; }

        /// <summary>会话解析出的目标。编辑器据此构造执行请求,不自行选文档/组件。</summary>
        public AiMo.Common.Targeting.SkillRunTargetInfo? Target { get; }

        public static async Task<HostSession> ConnectAsync(string sessionPipeName, CancellationToken cancellationToken = default)
        {
            ExecutionPipeClient pipe = await ExecutionPipeClient
                .ConnectAsync(sessionPipeName, ConnectTimeoutMilliseconds, cancellationToken).ConfigureAwait(false);
            HostInfo host = await pipe.HandshakeAsync(cancellationToken).ConfigureAwait(false);
            return new HostSession(pipe, host);
        }

        public Task<ExecutionReport> ExecuteAsync(
            ExecutionRequest request, Action<string> onPrint, CancellationToken cancellationToken = default)
        {
            return pipe.ExecuteAsync(request, onPrint, cancellationToken);
        }

        /// <summary>宿主视口截图(base64 JPEG,失败为空串)。</summary>
        public Task<string> ScreenShotAsync(int width, int height, CancellationToken cancellationToken = default)
        {
            return pipe.ScreenShotAsync(width, height, cancellationToken);
        }

        public void Dispose()
        {
            pipe.Dispose();
        }
    }
}
