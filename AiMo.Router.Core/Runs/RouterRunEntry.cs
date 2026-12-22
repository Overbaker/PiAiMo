// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;

namespace AiMo.Router.Core.Runs
{
    public enum RouterRunState
    {
        /// <summary>已受理,尚未拿到终态。</summary>
        Running = 0,

        /// <summary>已有唯一终态报告。</summary>
        Terminal = 1,
    }

    /// <summary>断线重连后取回的一次 run 的快照。</summary>
    public sealed record RouterRunModel(
        Guid RunId,
        RouterRunState State,
        DateTimeOffset StartedUtc,
        DateTimeOffset? CompletedUtc,
        ExecutionReport? Report);

    /// <summary>
    /// 注册表里的一条 run。
    ///
    /// 存在的全部理由是**终态恰好一份**:取消、宿主完成、超时、传输失败会同时到达,
    /// 四条路径各自 `return report` 的写法下,最先到的那份被后到的覆盖或并列发布,
    /// 于是调用方可能先收到 Cancelled 再收到 Succeeded —— 两份都"真实",但合起来是假的。
    /// 这里让四者竞争同一个 <see cref="Interlocked.CompareExchange(ref int,int,int)"/> 闸门,落败方无声退出。
    /// </summary>
    public sealed class RouterRunEntry : IDisposable
    {
        readonly TaskCompletionSource<ExecutionReport> completion =
            new(TaskCreationOptions.RunContinuationsAsynchronously);
        readonly CancellationTokenSource cancellation;

        int claimed;
        ExecutionReport? report;
        Composer.ComposerResult? composer;
        Sequence.SequenceResult? sequence;
        long completedAtTicks;

        /// <summary>
        /// 公开构造是为了让**终态闸门本身**能被直接施压 —— 那是这个类型存在的全部理由,
        /// 而经注册表间接构造会把并发压力测试稀释成对注册表的测试。
        /// </summary>
        public RouterRunEntry(
            Guid runId, string requestDigest, DateTimeOffset startedUtc, CancellationToken routerStopping)
        {
            RunId = runId;
            RequestDigest = requestDigest;
            StartedUtc = startedUtc;
            // 链接的是 router 关停 —— **不链接客户端连接**。关掉一条客户端管道不取消已受理的 run;
            // 截止时间由调用方在受理后 CancelAfter 挂上去。
            cancellation = CancellationTokenSource.CreateLinkedTokenSource(routerStopping);
        }

        public Guid RunId { get; }

        /// <summary>请求身份摘要。同 RunId 重投时用它区分「重试」与「换了内容却复用了 RunId」。</summary>
        public string RequestDigest { get; }

        public DateTimeOffset StartedUtc { get; }

        public CancellationToken Token => cancellation.Token;

        public Task<ExecutionReport> Completion => completion.Task;

        /// <summary>
        /// **由报告本身定义,而不是由闸门定义。**
        ///
        /// 闸门先置位、报告后写入的话,读者能看到「已终态但报告为 null」这一瞬 ——
        /// 于是 `GetRun` 回一个 State=Terminal 却没有 Report 的快照,`CancelRun` 回 AlreadyTerminal
        /// 却什么也取不到。两者都是"对的一半",合起来是假的。
        /// </summary>
        public bool IsTerminal => Volatile.Read(ref report) != null;

        public ExecutionReport? Report => Volatile.Read(ref report);

        public DateTimeOffset? CompletedUtc
        {
            get
            {
                long ticks = Interlocked.Read(ref completedAtTicks);
                return ticks == 0 ? null : new DateTimeOffset(ticks, TimeSpan.Zero);
            }
        }

        /// <summary>挂上截止时间。已过期则立刻取消 —— <c>CancelAfter</c> 收到负数会抛。</summary>
        internal void ApplyDeadline(DateTimeOffset deadlineUtc, DateTimeOffset now)
        {
            if (deadlineUtc == default) return;
            TimeSpan remaining = deadlineUtc - now;
            if (remaining <= TimeSpan.Zero)
            {
                Cancel();
                return;
            }
            try
            {
                cancellation.CancelAfter(remaining);
            }
            catch (ObjectDisposedException)
            {
                // run 已经收尾了,截止时间无事可做。
            }
        }

        internal void Cancel()
        {
            try
            {
                cancellation.Cancel();
            }
            catch (ObjectDisposedException)
            {
            }
        }

        /// <summary>
        /// 发布终态。**恰好一份**:先到者写入并返回 true,其余一律 false 且什么都不做。
        ///
        /// 排他用一个独立的 <c>claimed</c> 标志,而**可见性**由报告字段自己承担:
        /// 时间戳与报告都写完之后,`IsTerminal` 才会为真。先置位再填数据的顺序会让
        /// 一个已经"终态"的 run 在那一瞬拿不出任何终态数据。
        /// </summary>
        public bool TryComplete(
            ExecutionReport terminal, DateTimeOffset now,
            Composer.ComposerResult? composerResult = null,
            Sequence.SequenceResult? sequenceResult = null)
        {
            ArgumentNullException.ThrowIfNull(terminal);
            if (Interlocked.CompareExchange(ref claimed, 1, 0) != 0) return false;

            Interlocked.Exchange(ref completedAtTicks, now.ToUniversalTime().Ticks);
            Volatile.Write(ref composer, composerResult);
            Volatile.Write(ref sequence, sequenceResult);
            Volatile.Write(ref report, terminal);
            completion.SetResult(terminal);
            return true;
        }

        /// <summary>
        /// composer 的完整结果。
        ///
        /// 只留一份 <see cref="ExecutionReport"/> 是不够的:scaffold 的产出**就是**那段生成的代码,
        /// 而报告里没有它。断线重投同一个 RunId 时若只回报告,调用方会"成功地"拿到一个空结果 ——
        /// 既没重跑,也没拿到东西,而它想要的那段代码已经无处可取。
        /// </summary>
        public Composer.ComposerResult? ComposerResult => Volatile.Read(ref composer);

        /// <summary>
        /// 序列的完整结果。理由与 <see cref="ComposerResult"/> 同:序列的产出是**那一串逐步报告**,
        /// 只留一份终态 <see cref="ExecutionReport"/> 时,断线重投会"成功地"拿到一个空壳。
        /// </summary>
        public Sequence.SequenceResult? SequenceResult => Volatile.Read(ref sequence);

        public RouterRunModel ToModel() =>
            new(RunId, IsTerminal ? RouterRunState.Terminal : RouterRunState.Running, StartedUtc, CompletedUtc, Report);

        public void Dispose()
        {
            cancellation.Dispose();
        }
    }
}
