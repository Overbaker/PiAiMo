// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Router.Core.Runs
{
    public enum RouterLifecycleState
    {
        /// <summary>进程已起,尚未开始接受连接。</summary>
        Started = 0,

        /// <summary>正常服务中。</summary>
        Listening = 1,

        /// <summary>拒新连接,排空在飞 run。</summary>
        ShuttingDown = 2,

        /// <summary>已排空并退出。</summary>
        Terminated = 3,
    }

    /// <summary>Router 健康快照。全是**有界**计数 —— 不返回任何会随运行时长增长的集合。</summary>
    public sealed record RouterHealth(
        RouterLifecycleState State,
        int ActiveRuns,
        int MaxActiveRuns,
        int TerminalRuns,
        DateTimeOffset StartedUtc,
        string Version);

    /// <summary>
    /// Router 生命周期状态机:<c>Started → Listening → ShuttingDown → Terminated</c>,**单向**。
    ///
    /// 单向不是洁癖:能从 <c>ShuttingDown</c> 回到 <c>Listening</c> 的状态机,
    /// 意味着关停期间新连接可以把 router 重新拉活,于是「排空后退出」永远等不到那一刻。
    /// </summary>
    public sealed class RouterLifecycle
    {
        int state = (int)RouterLifecycleState.Started;

        public RouterLifecycleState State => (RouterLifecycleState)Volatile.Read(ref state);

        /// <summary>只有 <c>Listening</c> 接受新请求。</summary>
        public bool AcceptsRequests => State == RouterLifecycleState.Listening;

        public bool TryBeginListening() => TryAdvance(RouterLifecycleState.Listening);

        public bool TryBeginShutdown() => TryAdvance(RouterLifecycleState.ShuttingDown);

        public bool TryTerminate() => TryAdvance(RouterLifecycleState.Terminated);

        /// <summary>只允许严格前进。回退与原地都返回 false,而不是悄悄接受。</summary>
        bool TryAdvance(RouterLifecycleState next)
        {
            while (true)
            {
                int current = Volatile.Read(ref state);
                if (current >= (int)next) return false;
                if (Interlocked.CompareExchange(ref state, (int)next, current) == current) return true;
            }
        }
    }
}
