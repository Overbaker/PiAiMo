// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Runtime.Versioning;
using AiMo.Router.Core;
using AiMo.Router.Core.Abstractions;
using AiMo.Router.Core.Runs;
using AiMo.Router.Dispatch;
using AiMo.Router.NamedPipes;
using AiMo.Common.Paths;
using AiMo.Compile;

namespace AiMo.Router
{
    /// <summary>
    /// 组合根。**唯一知道所有具体实现的地方** —— 核心只认抽象,适配器只认自己那一层。
    /// 将来加 MCP,变化全部落在这个文件:多 new 一个适配器,核心一行不改。
    /// </summary>
    public sealed class RouterHost : IAsyncDisposable
    {
        public static readonly TimeSpan DefaultDrainTimeout = TimeSpan.FromMinutes(2);

        readonly RhinoScriptsCompiler compiler;

        public RouterHost(
            IHostTransport? transport = null, string? pipeName = null, IHostDiscovery? discovery = null)
        {
            // 缓存与产物归属由**同一个** router 实例持有:两者分家的话,缓存以为条目还在,
            // 而回收器早把文件删了 —— 这正是「缓存命中却 FileNotFoundException」的成因。
            var artifacts = new CompilationArtifactStore(PathManager.TempDllFolder);
            compiler = new RhinoScriptsCompiler(new CompilationCache(), artifacts);

            Transport = transport ?? new NamedPipeHostTransport();
            Discovery = discovery ?? new NamedPipeHostDiscovery();
            // 离线归档 lane 归组合根 new —— 核心只认 ILocalOperationLane,
            // 于是 AiMo.GhArchive 这个具体依赖不会渗进 AiMo.Router.Core。
            LocalLane = new RouterLocalOperationLane();
            Router = new RouterExecutionService(
                Transport, new RoslynScriptCompiler(compiler), localLane: LocalLane);
            Dispatcher = new RouterRequestDispatcher(Router, Discovery);
            Server = new RouterPipeServer(Dispatcher, pipeName);
            Reclaimer = new ArtifactReclaimer(artifacts);
        }

        public IHostTransport Transport { get; }
        public IHostDiscovery Discovery { get; }
        public ILocalOperationLane LocalLane { get; }
        public RouterExecutionService Router { get; }
        public RouterRequestDispatcher Dispatcher { get; }
        public RouterPipeServer Server { get; }
        public ArtifactReclaimer Reclaimer { get; }

        /// <summary>
        /// 回收器与生命周期先起来,监听最后起 —— 顺序反过来的话,第一个请求会赶在回收器之前到达,
        /// 而那一刻目录里还堆着上一任 router 留下的产物。
        /// </summary>
        public void StartCore()
        {
            Reclaimer.Start();
            Router.Lifecycle.TryBeginListening();
        }

        [SupportedOSPlatform("windows")]
        public void Start()
        {
            StartCore();
            Server.Start();
        }

        /// <summary>拒新连接 → 排空在飞 run → 退出。排空**不是**取消:已受理的 run 有权跑完。</summary>
        public async Task ShutdownAsync(TimeSpan? drainTimeout = null)
        {
            await Router.ShutdownAsync(drainTimeout ?? DefaultDrainTimeout).ConfigureAwait(false);
            await Server.DisposeAsync().ConfigureAwait(false);
            await Reclaimer.DisposeAsync().ConfigureAwait(false);
        }

        public async ValueTask DisposeAsync()
        {
            await Server.DisposeAsync().ConfigureAwait(false);
            await Reclaimer.DisposeAsync().ConfigureAwait(false);
            Router.Dispose();
        }
    }
}
