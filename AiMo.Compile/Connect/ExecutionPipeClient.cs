// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO;
using System.IO.Pipes;
using AiMo.Common.Execution;
using AiMo.Common.Transport;

namespace AiMo.Compile.Connect
{
    /// <summary>
    /// 宿主握手结果:编译要用的运行期版本与程序集路径 + 会话已解析的目标。
    /// 三者都来自真正在跑的 Rhino/GH 进程,客户端不猜、不编造。
    /// </summary>
    /// <summary>
    /// 握手回执。<paramref name="CoreAssemblyPaths"/> 与 <paramref name="Runtime"/> 是宿主那一代的
    /// 核心 BCL 与运行时代次 —— 旧宿主不报时分别是空数组与 <c>Unknown</c>,
    /// 由编译方决定回落(同代)还是失败(跨代),不得当作「不重要」。
    /// </summary>
    public sealed record HostInfo(
        string Version,
        string[] AssemblyPaths,
        AiMo.Common.Targeting.SkillRunTargetInfo? Target,
        string[] CoreAssemblyPaths,
        AiMo.Common.Execution.HostRuntimeFlavor Runtime);

    /// <summary>
    /// 会话(执行)管道客户端(v2 JSON 帧,异步)。一次 <see cref="ExecuteAsync"/> 读到 Report 帧即终止;
    /// 期间的 Print 帧经 <c>onPrint</c> 流式回调。旧的 <c>Run-CN-</c> 五字段帧 / EndFlag 轮询已删。
    /// </summary>
    public sealed class ExecutionPipeClient : IAsyncDisposable, IDisposable
    {
        readonly NamedPipeClientStream client;

        /// <summary>
        /// 单飞闸。一条管道上只有一个读者才有意义:编辑器保存脚本时会请求截图,若此刻正有一次执行在读 Print 帧,
        /// 两个读者会互相吃掉对方的终止帧,一次成功的运行就会被报成失败。
        /// </summary>
        readonly SemaphoreSlim exchange = new(1, 1);

        ExecutionPipeClient(NamedPipeClientStream stream)
        {
            client = stream;
        }

        public static async Task<ExecutionPipeClient> ConnectAsync(
            string sessionPipeName, int connectTimeoutMilliseconds, CancellationToken cancellationToken)
        {
            var stream = new NamedPipeClientStream(".", sessionPipeName, PipeDirection.InOut, PipeOptions.Asynchronous);
            await stream.ConnectAsync(connectTimeoutMilliseconds, cancellationToken).ConfigureAwait(false);
            return new ExecutionPipeClient(stream);
        }

        public async Task<HostInfo> HandshakeAsync(CancellationToken cancellationToken)
        {
            await exchange.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                await SendAsync(ExecutionPipeProtocol.Handshake(), cancellationToken).ConfigureAwait(false);
                ExecutionPipeMessage message = await ReceiveAsync(cancellationToken).ConfigureAwait(false);
                if (message.Kind != ExecutionPipeMessageKind.HostInfo)
                {
                    throw new InvalidDataException($"Expected HostInfo frame, got {message.Kind}.");
                }
                return new HostInfo(
                    message.HostVersion, message.HostAssemblyPaths, message.TargetInfo,
                    message.HostCoreAssemblyPaths, message.HostRuntime);
            }
            finally
            {
                exchange.Release();
            }
        }

        /// <summary>执行并等待终态报告。Print 帧在到达时立即回调,不缓冲到最后。</summary>
        public async Task<ExecutionReport> ExecuteAsync(
            ExecutionRequest request, Action<string> onPrint, CancellationToken cancellationToken)
        {
            await exchange.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                await SendAsync(ExecutionPipeProtocol.Execute(request), cancellationToken).ConfigureAwait(false);
                while (true)
                {
                    ExecutionPipeMessage message = await ReceiveAsync(cancellationToken).ConfigureAwait(false);
                    switch (message.Kind)
                    {
                        case ExecutionPipeMessageKind.Print:
                            onPrint(message.Text);
                            break;
                        case ExecutionPipeMessageKind.Report:
                            return Accept(message.Report, request.RunId);
                        default:
                            throw new InvalidDataException($"Unexpected frame during execution: {message.Kind}.");
                    }
                }
            }
            finally
            {
                exchange.Release();
            }
        }

        /// <summary>
        /// 只接受**本 run 的终态**报告。不校验就等于:一个迟到的、属于别的 run 的 Succeeded 报告
        /// 能让这次失败的执行以退出码 0 收场 —— 而 RunId 本来就是为此端到端携带的。
        /// </summary>
        static ExecutionReport Accept(ExecutionReport? report, Guid runId)
        {
            if (report == null)
            {
                throw new InvalidDataException("Report frame carries no report.");
            }
            if (report.RunId != runId)
            {
                throw new InvalidDataException($"Report belongs to run {report.RunId}, expected {runId}.");
            }
            if (!report.IsValidTerminal(out string reason))
            {
                throw new InvalidDataException($"Report is not a valid terminal report: {reason}");
            }
            return report;
        }

        /// <summary>请求宿主截图(base64 JPEG)。仅编辑器使用。</summary>
        public async Task<string> ScreenShotAsync(int width, int height, CancellationToken cancellationToken)
        {
            await exchange.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                await SendAsync(ExecutionPipeProtocol.ScreenShot(width, height), cancellationToken).ConfigureAwait(false);
                ExecutionPipeMessage message = await ReceiveAsync(cancellationToken).ConfigureAwait(false);
                return message.Kind == ExecutionPipeMessageKind.ScreenShotResult ? message.Text : "";
            }
            finally
            {
                exchange.Release();
            }
        }

        Task SendAsync(string frame, CancellationToken cancellationToken)
        {
            return PipeFraming.WriteAsync(client, frame, cancellationToken);
        }

        async Task<ExecutionPipeMessage> ReceiveAsync(CancellationToken cancellationToken)
        {
            string? frame = await PipeFraming.ReadAsync(client, cancellationToken).ConfigureAwait(false);
            if (frame == null)
            {
                throw new IOException("Session pipe closed before a terminal frame arrived.");
            }
            if (!ExecutionPipeProtocol.TryParse(frame, out ExecutionPipeMessage message))
            {
                throw new InvalidDataException("Malformed session pipe frame.");
            }
            return message;
        }

        public void Dispose()
        {
            exchange.Dispose();
            client.Dispose();
        }

        public async ValueTask DisposeAsync()
        {
            exchange.Dispose();
            await client.DisposeAsync().ConfigureAwait(false);
        }
    }
}
