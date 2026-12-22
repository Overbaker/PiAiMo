// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Diagnostics;
using System.Reflection;
using System.Runtime.Versioning;
using AiMo.Common.Transport;
using AiMo.Common.Router;

namespace AiMo.Router
{
    /// <summary>
    /// 常驻 router 的进程入口。
    ///
    /// **单实例、非守护**:每个 Windows 用户恰好一个 router,由命名互斥体保证;
    /// 它随拉起它的客户端进程生灭 —— 不注册服务、不开机自启、不做升级期进程替换。
    /// 这不是省事:一个能自启的常驻进程会在用户根本没在用 AiMo 的时候握着 Rhino 的控制管道,
    /// 而它的版本与当时装的插件是否匹配,没有任何东西保证。
    ///
    /// **不落任何进程状态到磁盘**(task 7.5 的判定点):在飞 run、幂等记录、终态保留、编译缓存
    /// 全部随进程生灭,磁盘上只有编译产物。router 不承诺重启后恢复工作,故没有任何状态需要跨进程存活 ——
    /// 判定结果是空集,因此**不建文件状态层**,而不是先建一个空壳等着以后填。
    /// </summary>
    public static class Program
    {
        public const int ExitSuccess = 0;
        public const int ExitAlreadyRunning = 0;
        public const int ExitUnusable = 2;
        public const int ExitStartupFailed = 3;
        public const int ExitListenerFailed = 4;

        public static async Task<int> Main(string[] args)
        {
            if (args.Contains("--wire-spec"))
            {
                Console.Out.Write(WireSpec());
                return ExitSuccess;
            }

            string pipeName = ControlPipeNames.RouterForCurrentUser();
            if (args.Contains("--print-pipe-name"))
            {
                Console.Out.WriteLine(pipeName);
                return ExitSuccess;
            }

            if (!OperatingSystem.IsWindows())
            {
                Console.Error.WriteLine("AiMo.Router hosts Windows named pipes and only runs on Windows.");
                return ExitUnusable;
            }
            return await RunAsync(args, pipeName).ConfigureAwait(false);
        }

        [SupportedOSPlatform("windows")]
        static async Task<int> RunAsync(string[] args, string pipeName)
        {
            int ownerPid = OwnerPidOf(args);
            bool ownerControl = args.Contains(RouterStartSpec.OwnerControlOption);
            if (ownerControl && (ownerPid <= 0 || !Console.IsInputRedirected))
            {
                Console.Error.WriteLine("Router owner control requires an owner pid and redirected input.");
                return ExitStartupFailed;
            }
            string mutexName = @"Local\AiMo.Router." + ControlPipeNames.ComputeUserScope(Environment.UserName);
            using var single = RouterInstanceLease.TryAcquire(mutexName);

            if (single == null)
            {
                // 已经有一个了。**不成为服务端** —— 报出既有管道名让调用方去连它,然后退出。
                // 两个 router 同时监听同一条管道,请求会随机落到其中一个,而它们的运行注册表各是各的。
                Console.Out.WriteLine(pipeName);
                Console.Out.WriteLine(RouterStartupProtocol.Serialize(new RouterStartupRecord(
                    "existing", Environment.ProcessId, OwnerPidOf(args), pipeName)));
                return ExitAlreadyRunning;
            }

            await using var host = new RouterHost(pipeName: pipeName);
            host.Server.ListenerGaveUp += message => Console.Error.WriteLine(message);

            using var quit = new CancellationTokenSource();
            ConsoleCancelEventHandler cancel = (_, eventArgs) =>
            {
                eventArgs.Cancel = true;
                quit.Cancel();
            };
            Console.CancelKeyPress += cancel;
            try
            {
                host.Start();
                Task owner = WatchOwnerAsync(ownerPid, quit.Token);
                if (ownerControl)
                    // Console.In can complete ReadAsync synchronously by blocking; keep it off startup's continuation.
                    owner = RouterOwnerControl.WaitForEitherAsync(owner,
                        Task.Run(() => RouterOwnerControl.WaitAsync(Console.In, quit.Token), quit.Token));
                RouterProcessStopReason reason = await RouterProcessLifetime.WaitAsync(
                    host.Server.Ready, host.Server.ListenerFailure,
                    owner, quit.Token,
                    () =>
                    {
                        // Keep the legacy pipe-name line, but emit it only after accepting has begun.
                        Console.Out.WriteLine(pipeName);
                        Console.Out.WriteLine(RouterStartupProtocol.Serialize(new RouterStartupRecord(
                            "ready", Environment.ProcessId, OwnerPidOf(args), pipeName)));
                        Console.Out.Flush();
                    }, TimeSpan.FromSeconds(20)).ConfigureAwait(false);
                string? failure = reason switch
                {
                    RouterProcessStopReason.ListenerFailed => "listener_failed",
                    RouterProcessStopReason.StartupTimedOut => "startup_timeout",
                    RouterProcessStopReason.StartupFailed => "startup_failed",
                    RouterProcessStopReason.OwnerUnavailable => "owner_unavailable",
                    _ => null,
                };
                if (failure != null)
                {
                    Console.Out.WriteLine(RouterStartupProtocol.Serialize(new RouterStartupRecord(
                        "failed", Environment.ProcessId, OwnerPidOf(args), pipeName, failure)));
                    Console.Out.Flush();
                }
                return reason == RouterProcessStopReason.ListenerFailed ? ExitListenerFailed
                    : failure != null ? ExitStartupFailed : ExitSuccess;
            }
            finally
            {
                Console.CancelKeyPress -= cancel;
                quit.Cancel();
                await host.ShutdownAsync().ConfigureAwait(false);
            }
        }

        /// <summary>
        /// <c>--owner-pid</c> 让 router 随它的客户端生灭。没给就只听 Ctrl-C ——
        /// 那意味着调用方接管了 router 的寿命,而不是让它变成一个没人管的常驻进程。
        /// </summary>
        static int OwnerPidOf(string[] args)
        {
            int index = Array.IndexOf(args, "--owner-pid");
            return index >= 0 && index + 1 < args.Length && int.TryParse(args[index + 1], out int pid) && pid > 0 ? pid : 0;
        }

        static async Task WatchOwnerAsync(int ownerPid, CancellationToken cancellationToken)
        {
            if (ownerPid <= 0)
            {
                await Task.Delay(Timeout.Infinite, cancellationToken).ConfigureAwait(false);
                return;
            }
            try
            {
                using Process owner = Process.GetProcessById(ownerPid);
                await owner.WaitForExitAsync(cancellationToken).ConfigureAwait(false);
            }
            catch (ArgumentException)
            {
                // 拿到 pid 时它已经不在了 —— 那就是"客户端没了",立刻收尾。
            }
        }

        /// <summary>机器可读的第一跳 wire spec。内嵌资源,与守卫对账的是同一份字节。</summary>
        public static string WireSpec()
        {
            const string resource = "AiMo.Router.wire-spec.v3.json";
            using Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resource)
                ?? throw new InvalidOperationException($"Missing embedded wire spec: {resource}");
            using var reader = new StreamReader(stream);
            return reader.ReadToEnd();
        }
    }
}
