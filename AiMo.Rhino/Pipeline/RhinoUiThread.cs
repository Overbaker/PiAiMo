// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Diagnostics;
using AiMo.Common.Router;
using AiMo.Common.Threading;
using Rhino;

namespace AiMo.Rhino.Pipeline
{
    /// <summary>
    /// Rhino 侧 UI 线程编组的**唯一**入口,与 GH 侧共用同一份 <see cref="UiDispatcher"/> 纯核。
    ///
    /// 存在的理由是一个真实缺陷(2026-07-27 真机复现):裸调 <c>RhinoApp.InvokeAndWait</c> 时,
    /// **两个并发请求就足以把 UI 委托队列永久堵死** —— 托管栈显示
    /// <c>Thread.Sleep</c> ← <c>InvokeAndWait</c> ← <c>CreateSession</c>,而 UI 线程本身空闲:
    /// 委托投出去了,却再也没被执行,此后每个请求都排在它后面,控制管道就此失聪且不自愈。
    ///
    /// 本调度器改为「<c>InvokeOnUiThread</c> 投递 + 自持 TaskCompletionSource 等待」:
    /// 每次调用自带独立的完成源,并发安全性不再依赖宿主那个共享的等待状态。
    /// 已在 UI 线程时就地执行,故嵌套调用不会自锁。
    ///
    /// 投递经 <see cref="Activity"/> 记账(host-integration 12.2):Status 自述据此给 Rhino lane
    /// 报「UI 线程近来是否跑过委托 / 有没有委托在等或卡在跑」。记账不改变投递与执行本身。
    /// </summary>
    static class RhinoUiThread
    {
        public static readonly UiThreadActivity Activity = new UiThreadActivity();

        public static readonly IUiDispatcher Dispatcher = new UiDispatcher(
            Activity.Track(action => RhinoApp.InvokeOnUiThread(action, null)),
            () => !RhinoApp.InvokeRequired);
    }

    /// <summary>
    /// 投到 UI 线程的委托的**观测账**:投递时刻、开跑时刻、最近一次跑完的时刻。
    ///
    /// 只记经投递的委托 —— 已在 UI 线程时 <see cref="UiDispatcher"/> 就地执行、不经投递,
    /// 而那种情形本身就说明 UI 线程在跑。用单调时钟(<see cref="Stopwatch"/>),不受系统改时影响。
    /// </summary>
    sealed class UiThreadActivity
    {
        readonly object gate = new object();
        readonly Dictionary<long, long> waiting = new Dictionary<long, long>();
        readonly Dictionary<long, long> running = new Dictionary<long, long>();
        long nextId;
        long lastRan;
        bool hasRun;

        public Action<Action> Track(Action<Action> post)
        {
            if (post == null) throw new ArgumentNullException(nameof(post));
            return action =>
            {
                long id;
                lock (gate)
                {
                    id = ++nextId;
                    waiting[id] = Stopwatch.GetTimestamp();
                }
                try
                {
                    post(() =>
                    {
                        lock (gate)
                        {
                            waiting.Remove(id);
                            running[id] = Stopwatch.GetTimestamp();
                        }
                        try
                        {
                            action();
                        }
                        finally
                        {
                            lock (gate)
                            {
                                running.Remove(id);
                                lastRan = Stopwatch.GetTimestamp();
                                hasRun = true;
                            }
                        }
                    });
                }
                catch
                {
                    // 投递本身失败:这个委托不会再跑,不能让它永远挂在「在等」里。
                    lock (gate) waiting.Remove(id);
                    throw;
                }
            };
        }

        /// <summary>把当前观测写到 lane 上(毫秒年龄;无观测的项留 null,序列化时省略)。</summary>
        public void ApplyTo(HostLaneDescriptor lane)
        {
            if (lane == null) return;
            long now = Stopwatch.GetTimestamp();
            lock (gate)
            {
                lane.UiThreadLastRanMs = hasRun ? AgeMs(now, lastRan) : (long?)null;
                lane.UiThreadWaitingMs = OldestAgeMs(now, waiting);
                lane.UiThreadBusyMs = OldestAgeMs(now, running);
            }
        }

        static long? OldestAgeMs(long now, Dictionary<long, long> stamps)
        {
            if (stamps.Count == 0) return null;
            long oldest = long.MaxValue;
            foreach (long stamp in stamps.Values)
            {
                if (stamp < oldest) oldest = stamp;
            }
            return AgeMs(now, oldest);
        }

        static long AgeMs(long now, long then) =>
            Math.Max(0, (now - then) * 1000 / Stopwatch.Frequency);
    }
}
