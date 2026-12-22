// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Execution;

namespace AiMo.Rhino.Pipeline
{
    /// <summary>
    /// Rhino 全局单写执行队列。不变量:严格 FIFO 且任意时刻至多一个 work 在执行(并行度恒 =1),
    /// 因为 Rhino 命令不可安全并发。所有 session 注入同一队列;每次执行是独立的 <see cref="RhinoRunSession"/>。
    /// 用串行任务链实现(而非 SemaphoreSlim)以契约化保证 FIFO 顺序。
    ///
    /// **两个完成源,不是一个。** 调用方等的那份任务与排队用的那条链是分开的:
    /// **排队期间**的取消立即完成前者,而后者仍要等前驱结束才跳过被取消的工作项。
    ///
    /// 合成一个会怎样(这正是本类此前的样子):等待前驱时不观察取消令牌,于是前面有一项卡住时,
    /// 后面每个请求都只能吃满自己的截止时间,再加 router 侧 30 秒 drain —— 一个默认 120 秒的请求
    /// 要到约 150 秒才拿到终态。2026-08-20 实测 149.4 秒就是这么来的。
    ///
    /// 而**不能**图省事写成 <c>previous.WaitAsync(cancellationToken)</c>:那个被取消的任务
    /// 同时是 FIFO 尾,它一提前完成,下一项就会在前驱**仍在运行**时启动,并行度 1 当场破掉。
    ///
    /// **⛔ 不支持重入。** 在 work 里再调 <see cref="EnqueueAsync"/> 并等待其结果会死锁:
    /// 嵌套项的前驱正是外层那一项。这是有意的 —— 此前的写法在这种情况下会让嵌套项**立即开跑**,
    /// 即在前驱仍持有单写权时并发动文档。一个会挂住并最终撞上截止时间的调用,
    /// 好过一次静默的单写违约。
    /// </summary>
    public sealed class RhinoExecutionQueue
    {
        readonly object _gate = new object();
        Task _tail = Task.CompletedTask;

        public Task<ExecutionReport> EnqueueAsync(
            Func<CancellationToken, Task<ExecutionReport>> work,
            CancellationToken cancellationToken)
        {
            if (work == null)
            {
                throw new ArgumentNullException(nameof(work));
            }

            var slot = new Slot();
            // 尾巴的占位:**在任何委托可能开跑之前**就装进 _tail。
            // 若等 RunAfterAsync 返回再赋值,一个同步跑完的 work 会让后来者读到旧尾巴。
            var handoff = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            Task previous;

            lock (_gate)
            {
                previous = _tail;
                _tail = handoff.Task;
            }

            RegisterQueuedCancellation(slot, cancellationToken);

            // **出锁之后才启动**。前驱已完成时 RunAfterAsync 会一路同步跑进 work,
            // 而 Rhino 的执行是同步的 —— 在锁里启动等于让整条命令持锁执行,
            // 于是其他入队者连自己的取消注册都排不上。
            _ = RunAfterAsync(previous, work, cancellationToken, slot, handoff);

            return slot.Caller.Task;
        }

        /// <summary>
        /// **只在还没开跑时**才允许取消完成调用方那一份。
        ///
        /// 已经开跑的 Rhino 命令不可抢占。那时若回一句"已取消",调用方会以为文档没被动过 ——
        /// 而命令仍在写,它甚至可能成功。于是"取消"变成一条谎报,调用方可能据此立刻再发一次。
        /// 排队中取消(本类要解决的那个问题)与执行中取消(本来就只能等)是两件事。
        /// </summary>
        static void RegisterQueuedCancellation(Slot slot, CancellationToken cancellationToken)
        {
            if (!cancellationToken.CanBeCanceled)
            {
                return;
            }

#if NETFRAMEWORK
            // net48 没有 Register(Action<object?, CancellationToken>, object?) —— 那个重载 .NET 6 才加。
            // 退回单参重载并闭包捕获令牌:回调拿到的 token 本就是**注册所在的那个令牌**,
            // 与这里捕获的 cancellationToken 是同一个,语义一致,代价只是一次闭包分配。
            CancellationTokenRegistration registration = cancellationToken.Register(
                state =>
                {
                    var slot = (Slot)state;
                    if (slot.TryCancel())
                    {
                        // 带上触发的那个令牌:调用方据此分辨"是谁取消了我"。
                        slot.Caller.TrySetCanceled(cancellationToken);
                    }
                },
                slot);
#else
            CancellationTokenRegistration registration = cancellationToken.Register(
                static (state, token) =>
                {
                    var slot = (Slot)state!;
                    if (slot.TryCancel())
                    {
                        // 带上触发的那个令牌:调用方据此分辨"是谁取消了我"。
                        slot.Caller.TrySetCanceled(token);
                    }
                },
                slot);
#endif

            // 注册随任务完成一起注销:否则一个长命令牌(例如一次会话的令牌)会把每一次入队的
            // 注册都攒在自己身上,而那些任务早就结束了。
            slot.Caller.Task.ContinueWith(
                static (_, state) => ((CancellationTokenRegistration)state!).Dispose(),
                registration,
                CancellationToken.None,
                TaskContinuationOptions.ExecuteSynchronously,
                TaskScheduler.Default);
        }

        /// <summary>
        /// FIFO 尾。**必须等前驱真正结束**才继续 —— 这条链就是并行度 1 的载体。
        /// 被取消的工作项在这里被跳过,而它的调用方早在取消那一刻就已经收到答案了。
        /// </summary>
        static async Task RunAfterAsync(
            Task previous,
            Func<CancellationToken, Task<ExecutionReport>> work,
            CancellationToken cancellationToken,
            Slot slot,
            TaskCompletionSource<bool> handoff)
        {
            try
            {
                try
                {
                    await previous.ConfigureAwait(false);
                }
                catch
                {
                    // 前一项的失败/取消不得阻塞队列。
                }

                // 轮到它了:抢一次 Queued → Running。抢不到说明取消已经赢了,不跑。
                if (cancellationToken.IsCancellationRequested || !slot.TryStart())
                {
                    slot.Caller.TrySetCanceled(cancellationToken);
                    return;
                }

                try
                {
                    ExecutionReport report = await work(cancellationToken).ConfigureAwait(false);
                    slot.Caller.TrySetResult(report);
                }
                catch (OperationCanceledException)
                {
                    slot.Caller.TrySetCanceled(cancellationToken);
                }
                catch (Exception exception)
                {
                    slot.Caller.TrySetException(exception);
                }
            }
            finally
            {
                // 放行下一项 —— **只在 work 真正结束之后**。
                // 放在 finally 是因为这条链一旦漏放就会永久堵死整个队列。
                handoff.TrySetResult(true);
            }
        }

        /// <summary>
        /// 一项排队工作的状态。<c>Queued → Running</c> 与 <c>Queued → Cancelled</c> 二者只能有一个赢,
        /// 于是"开跑"与"取消"不可能同时成立 —— 那正是"报了取消、命令却还在写"的成因。
        /// </summary>
        sealed class Slot
        {
            const int Queued = 0;
            const int Running = 1;
            const int Cancelled = 2;

            int _state = Queued;

            public TaskCompletionSource<ExecutionReport> Caller { get; } =
                new TaskCompletionSource<ExecutionReport>(TaskCreationOptions.RunContinuationsAsynchronously);

            public bool TryStart() => Interlocked.CompareExchange(ref _state, Running, Queued) == Queued;

            public bool TryCancel() => Interlocked.CompareExchange(ref _state, Cancelled, Queued) == Queued;
        }
    }
}
