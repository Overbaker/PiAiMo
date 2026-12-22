// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO;
using System.IO.Pipes;
using System.Runtime.Versioning;
using AiMo.Common.Execution;
using AiMo.Common.Router;
using AiMo.Common.Transport;
using AiMo.Router.Dispatch;

namespace AiMo.Router.NamedPipes
{
    /// <summary>
    /// 第一跳监听池。
    ///
    /// 补队策略复用 <see cref="ControlListenerPool"/>(两个插件已在用同一份):
    /// accept 成功立刻补一个、accept 前失败退避后补、连续失败到顶停手并说出来。
    /// 静默停手会表现成「router 无声无息地不再响应」,而那是最难查的一类故障。
    ///
    /// **一次连接一个请求**:读一帧、答一帧、关闭。与第二跳控制管道同形,
    /// 也让并发计数是精确的 —— 连接寿命等于请求寿命,不会有"连着但闲着"的槽位。
    /// </summary>
    public sealed class RouterPipeServer : IAsyncDisposable
    {
        public const int WaitingSlots = 4;
        public const int MaxConcurrentDispatch = 16;

        /// <summary>连上却不发帧的连接不该一直占着槽位。</summary>
        public static readonly TimeSpan FirstFrameTimeout = TimeSpan.FromSeconds(30);

        // 排空余量曾经住在这里,现已上提到 RouterControlPipeProtocol.DrainMargin ——
        // 它是两种传输绑定共用的协议常量,而守卫禁止 Remote 引用 NamedPipes,
        // 放在这儿等于逼远程侧自己写一份,那正是它当初漏掉这段余量的原因。
        // **不留转发属性**:同名的本地别名会让下一个人以为它是管道特有的,于是继续往这里加共享约束。

        /// <summary>写应答的上限。不读的客户端不该既占着派发名额,又让 router 退不出去。</summary>
        public static readonly TimeSpan ResponseWriteTimeout = TimeSpan.FromSeconds(30);

        /// <summary>
        /// 管道实例总数 = 并发派发上限 + 等待槽。第 17 个客户端仍需要一个实例才能被**告知**它忙,
        /// 实例数卡在 16 的话它连不上,于是"忙"会伪装成"router 挂了"。
        /// </summary>
        public const int MaxServerInstances = MaxConcurrentDispatch + WaitingSlots;

        readonly RouterRequestDispatcher dispatcher;
        readonly ControlListenerPool pool = new(WaitingSlots);
        readonly CancellationTokenSource stopping = new();
        readonly List<Task> slots = new();
        readonly Func<DateTimeOffset> clock;
        readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
        readonly TaskCompletionSource<string> listenerFailure = new(TaskCreationOptions.RunContinuationsAsynchronously);

        int dispatching;
        int started;

        // Tests replace only OS listener creation; production always uses CurrentUserPipeSecurity.
        internal Func<NamedPipeServerStream>? ListenerFactory { get; init; }

        public RouterPipeServer(
            RouterRequestDispatcher dispatcher, string? pipeName = null, Func<DateTimeOffset>? clock = null)
        {
            this.dispatcher = dispatcher ?? throw new ArgumentNullException(nameof(dispatcher));
            this.clock = clock ?? (() => DateTimeOffset.UtcNow);
            PipeName = pipeName ?? ControlPipeNames.RouterForCurrentUser();
        }

        public string PipeName { get; }

        /// <summary>当前正在派发的请求数。</summary>
        public int Dispatching => Volatile.Read(ref dispatching);

        /// <summary>Completes only after an OS pipe instance has actually been created.</summary>
        public Task Ready => ready.Task;

        /// <summary>Permanent listener failure, independent of localized diagnostic text.</summary>
        public Task<string> ListenerFailure => listenerFailure.Task;

        /// <summary>连续的 accept 前失败次数到顶时触发。**必须被听见** —— 到这一步 router 已经失聪。</summary>
        public event Action<string>? ListenerGaveUp;

        [SupportedOSPlatform("windows")]
        public void Start()
        {
            ObjectDisposedException.ThrowIf(Volatile.Read(ref disposed) != 0, this);
            if (Interlocked.Exchange(ref started, 1) != 0)
                throw new InvalidOperationException("Router listener pool has already been started.");
            for (int i = 0; i < WaitingSlots; i++) Spawn();
        }

        /// <summary>
        /// 起一个替补槽位,并顺手把已经跑完的槽位从表里摘掉。
        ///
        /// 不摘就是一条泄漏:每接一个连接补一个 Task,而这张表**只**在 dispose 时用一次。
        /// 一个常驻数天、接过几十万次连接的 router 会攒下几十万个已完成的 Task 引用 ——
        /// 每个都很小,但它们永远不会走。
        /// </summary>
        [SupportedOSPlatform("windows")]
        void Spawn()
        {
            lock (slots)
            {
                if (Volatile.Read(ref disposed) != 0 || pool.IsDisposed) return;
                slots.RemoveAll(slot => slot.IsCompleted);
                slots.Add(Task.Run(RunSlotAsync));
            }
        }

        [SupportedOSPlatform("windows")]
        async Task RunSlotAsync()
        {
            bool replaced = false;
            NamedPipeServerStream? server = null;
            try
            {
                server = ListenerFactory?.Invoke() ?? CurrentUserPipeSecurity.Create(
                    PipeName,
                    PipeDirection.InOut,
                    MaxServerInstances,
                    PipeTransmissionMode.Byte,
                    // 不继承:子进程不该继承一条能提交任意代码的管道句柄。
                    PipeOptions.Asynchronous,
                    inBufferSize: 0,
                    outBufferSize: 0);

                Task accepting = server.WaitForConnectionAsync(stopping.Token);
                if (!accepting.IsFaulted && !accepting.IsCanceled && !stopping.IsCancellationRequested && !pool.IsDisposed)
                    ready.TrySetResult();
                await accepting.ConfigureAwait(false);

                if (pool.OnAccepted() == ListenerReplacement.Immediate)
                {
                    replaced = true;
                    Spawn();
                }

                await ServeAsync(server).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                // 关停中。不补队。
                return;
            }
            catch (IOException exhausted) when (IsInstanceExhaustion(exhausted))
            {
                // **实例被占满,不是启动失败。**
                //
                // 这两者必须分开:GiveUp 计数是为永久性故障准备的(运行时不兼容、管道名被占),
                // 而实例占满按定义是暂时的 —— 已连上的那些迟早会走。
                // 混为一谈的后果是致命的:20 个连上却不发帧的客户端能把实例吃光,
                // 于是每次补队都失败、连续 8 次后监听池停手,而当那些连接超时退出时,
                // 已经没有任何监听者了 —— router 从此永久失聪,直到重启。
                await Task.Delay(pool.RetryDelayMilliseconds, CancellationToken.None).ConfigureAwait(false);
                if (!stopping.IsCancellationRequested) Spawn();
                return;
            }
            catch (Exception)
            {
                // accept 之前就失败了 —— 由下面的补队策略决定退避还是停手。
            }
            finally
            {
                if (server != null) await server.DisposeAsync().ConfigureAwait(false);
            }

            switch (pool.OnSlotFinished(replaced))
            {
                case ListenerReplacement.Immediate:
                    Spawn();
                    break;
                case ListenerReplacement.AfterBackoff:
                    await Task.Delay(pool.RetryDelayMilliseconds, CancellationToken.None).ConfigureAwait(false);
                    if (!stopping.IsCancellationRequested) Spawn();
                    break;
                case ListenerReplacement.GiveUp:
                    string message = $"Router pipe '{PipeName}' failed to start {pool.MaxConsecutiveStartupFailures} times in a row.";
                    if (listenerFailure.TrySetResult(message))
                    {
                        pool.MarkDisposed();
                        ready.TrySetException(new IOException("Router listener failed before readiness."));
                        ListenerGaveUp?.Invoke(message);
                    }
                    break;
            }
        }

        async Task ServeAsync(PipeStream connection)
        {
            string? raw;
            using (var idle = CancellationTokenSource.CreateLinkedTokenSource(stopping.Token))
            {
                idle.CancelAfter(FirstFrameTimeout);
                raw = await PipeFraming.ReadAsync(connection, idle.Token).ConfigureAwait(false);
            }
            if (raw == null) return;

            // 第 17 个并发请求立即回 RouterBusy,**不排队** —— 排队会把"忙"伪装成"慢",调用方无从退避。
            if (Interlocked.Increment(ref dispatching) > MaxConcurrentDispatch)
            {
                Interlocked.Decrement(ref dispatching);
                await RespondAsync(connection, RouterControlPipeProtocol.Error(
                    RequestIdOf(raw), SkillErrorCodes.RouterBusy,
                    $"{MaxConcurrentDispatch} requests already in flight.")).ConfigureAwait(false);
                return;
            }

            try
            {
                RouterResponseFrame response = await HandleAsync(raw).ConfigureAwait(false);
                await RespondAsync(connection, response).ConfigureAwait(false);
            }
            finally
            {
                Interlocked.Decrement(ref dispatching);
            }
        }

        async Task<RouterResponseFrame> HandleAsync(string raw)
        {
            if (!RouterControlPipeProtocol.TryParseRequest(raw, out RouterRequestFrame frame))
            {
                return RouterRequestDispatcher.Malformed("Malformed or non-v2 router frame.");
            }

            using var budget = CancellationTokenSource.CreateLinkedTokenSource(stopping.Token);
            TimeSpan wait = BudgetFor(frame);
            if (wait > TimeSpan.Zero) budget.CancelAfter(wait);

            try
            {
                return await dispatcher.DispatchAsync(frame, budget.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                return RouterControlPipeProtocol.Error(
                    frame.RequestId, SkillErrorCodes.ExecutionTimedOut, "Router gave up waiting for a terminal report.");
            }
            catch (Exception ex)
            {
                return RouterControlPipeProtocol.Error(frame.RequestId, SkillErrorCodes.RouterFailed, ex.Message);
            }
        }

        /// <summary>预算算法归 <see cref="RouterControlPipeProtocol.BudgetFor"/>,两种绑定共用一份。</summary>
        TimeSpan BudgetFor(RouterRequestFrame frame) => RouterControlPipeProtocol.BudgetFor(frame, clock);

        /// <summary>
        /// 写应答**必须有界**。
        ///
        /// 一个连上却不再读的客户端会让 <c>WriteAsync</c> 无限期挂在管道缓冲区上:
        /// 它占着一个派发名额不放,16 个这样的客户端就能让 router 对所有人回 RouterBusy;
        /// 而关停时 <c>WhenAll</c> 会一直等这些写操作,于是 router 连退出都做不到。
        /// 应答写不出去不影响终态 —— 那份报告已经在注册表里,客户端重连用 GetRun 就能取回。
        /// </summary>
        async Task RespondAsync(PipeStream connection, RouterResponseFrame response)
        {
            using var budget = CancellationTokenSource.CreateLinkedTokenSource(stopping.Token);
            budget.CancelAfter(ResponseWriteTimeout);
            try
            {
                await PipeFraming.WriteAsync(
                    connection, RouterControlPipeProtocol.Serialize(response), budget.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                // 对端不读了,或 router 在关停。终态另有出处,不为这条连接继续等下去。
            }
            catch (IOException)
            {
                // 客户端已经走了。**这不取消那次 run** —— 断连不等于放弃,重连后用 GetRun 取回终态。
            }
            catch (ObjectDisposedException)
            {
            }
        }

        /// <summary>`ERROR_PIPE_BUSY`。所有管道实例都被占着。</summary>
        const int PipeBusyNativeError = 231;

        /// <summary>
        /// 管道实例被占满 —— 暂时性的,不该计入"启动连续失败"。
        ///
        /// **按 HRESULT 判,不按消息文本判**:Windows 的系统异常消息是本地化的,
        /// 在中文系统上匹配 "All pipe instances are busy" 永远不成立 ——
        /// 于是这道保护在最需要它的那台机器上恰好失效,监听池照样被打死。
        /// 文本匹配留作兜底,以防某条路径没带上原生错误码。
        /// </summary>
        static bool IsInstanceExhaustion(IOException exception) =>
            (exception.HResult & 0xFFFF) == PipeBusyNativeError
            || exception.Message.IndexOf("All pipe instances are busy", StringComparison.OrdinalIgnoreCase) >= 0;

        /// <summary>畸形帧也要尽力把 RequestId 挖出来,否则客户端连"这条应答是回哪个请求的"都对不上。</summary>
        static Guid RequestIdOf(string raw) =>
            RouterControlPipeProtocol.TryParseRequest(raw, out RouterRequestFrame frame) ? frame.RequestId : Guid.Empty;

        int disposed;

        /// <summary>
        /// **幂等**。正常关停路径是「ShutdownAsync 收尾 → 作用域退出再 dispose 一次」,
        /// 第二次调用会撞上一个已经 dispose 的 <c>CancellationTokenSource</c> ——
        /// 于是一次干净的关停以 <c>ObjectDisposedException</c> 收场。
        /// </summary>
        public async ValueTask DisposeAsync()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;

            pool.MarkDisposed();
            ready.TrySetCanceled();
            listenerFailure.TrySetCanceled();
            stopping.Cancel();

            Task[] pending;
            lock (slots) pending = slots.ToArray();
            try
            {
                await Task.WhenAll(pending).ConfigureAwait(false);
            }
            catch (Exception)
            {
                // 槽位在关停途中出错不影响关停本身。
            }
            stopping.Dispose();
        }
    }
}
