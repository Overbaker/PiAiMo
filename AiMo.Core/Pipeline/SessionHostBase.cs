// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using AiMo.Common.Execution;

namespace AiMo.Core.Pipeline
{
    /// <summary>
    /// 会话中枢的生命周期骨架：控制管道的起停、活动会话集合、取消注册表、收尾顺序。
    ///
    /// **只装这些**。`CreateSession` / `ResumeSession` / `GetStatus` / `DescribeInstance`
    /// 在两个宿主里是**同名不同义**（Rhino 按文档定目标；Grasshopper 要先经一整套组件解析，
    /// 见 design §9.4b），强行统一只会换来一个满是宿主分支的方法 ——
    /// 那比两份清晰的实现更难维护，也更容易在改一侧时误伤另一侧。
    ///
    /// 抽它的理由不是"消重复"（真正逐字相同的只有约 50 行），是这段骨架里有**收尾顺序**：
    /// 先停控制管道（不再接新会话）→ 再关全部在场会话 → 最后清列表。
    /// 两份实现意味着这个顺序可能各改各的，而顺序错了的症状是收尾期偶发的空引用，不是崩溃。
    /// </summary>
    public abstract class SessionHostBase : IDisposable
    {
        readonly List<SessionPipeServerBase> sessions = new List<SessionPipeServerBase>();

        ControlPipeServerBase controlPipeServer;
        bool started;

        protected object SyncRoot { get; } = new object();

        /// <summary>本进程的取消注册表。两个宿主共用同一份语义：协作式，只保证阶段边界看到取消。</summary>
        protected RunCancellationRegistry Cancellations { get; } = new RunCancellationRegistry();

        /// <summary>各宿主自己的控制管道服务端。仅在 <see cref="EnsureStarted"/> 内调用一次。</summary>
        protected abstract ControlPipeServerBase CreateControlPipeServer();

        /// <summary>控制管道起来之后。Rhino 用它订阅宿主退出事件。</summary>
        protected virtual void OnStarted()
        {
        }

        /// <summary>收尾时的宿主侧额外清理（解订阅、释放租约、清各自的注册表）。</summary>
        protected virtual void OnDisposing()
        {
        }

        public void EnsureStarted()
        {
            if (started) return;
            lock (SyncRoot)
            {
                if (started) return;

                controlPipeServer = CreateControlPipeServer();
                controlPipeServer.Start();
                OnStarted();
                started = true;
            }
        }

        /// <summary>受理 <c>CancelRun</c>。协作式:进行中的宿主命令不可抢占,只保证后续阶段边界看到取消。</summary>
        public bool CancelRun(Guid runId) => Cancellations.Cancel(runId);

        /// <summary>把本 run 的取消源登记给控制管道;返回值须随 run 一并释放。</summary>
        public IDisposable RegisterCancellation(Guid runId, CancellationTokenSource source)
            => Cancellations.Register(runId, source);

        protected void TrackSession(SessionPipeServerBase session)
        {
            lock (SyncRoot)
            {
                sessions.Add(session);
            }
        }

        protected void UntrackSession(SessionPipeServerBase session)
        {
            lock (SyncRoot)
            {
                sessions.Remove(session);
            }
        }

        /// <summary>
        /// **废弃**一条还没有人连上的会话(按管道名)。
        ///
        /// 叫 Abandon 不叫 Close:它不是正常生命周期的「关闭」,是「创建受挫时的资源废弃」——
        /// 宿主拉起编辑器的顺序是「先建会话拿管道名 → 再起进程连上来」,进程起不来时
        /// 那条管道会挂着等一个永不到来的连接(一分钟看门狗兜底,但立即回收更干净)。
        /// 泛泛的 Close 会诱导后人把它错用进正常卸载流程。
        ///
        /// <c>Dispose</c> 在锁外做:它会触发 <c>Disconnected</c> 事件,
        /// 而事件处理器要取 <see cref="SyncRoot"/>。同线程重入虽合法,但跨线程回调就不是了。
        /// </summary>
        public bool AbandonSession(string serverName)
        {
            if (string.IsNullOrEmpty(serverName)) return false;

            SessionPipeServerBase found;
            lock (SyncRoot)
            {
                found = sessions.FirstOrDefault(x => x.CurrentServerName == serverName);
                if (found == null) return false;
                sessions.Remove(found);
            }
            found.Dispose();
            return true;
        }

        public void Dispose()
        {
            lock (SyncRoot)
            {
                // 顺序是这段代码存在的理由：先停控制管道，此后不再接新会话；
                // 再关在场会话；最后才清列表。反过来做会在收尾期间放进新会话，而它永远不会被关掉。
                OnDisposing();
                controlPipeServer?.Dispose();
                foreach (SessionPipeServerBase session in sessions.ToArray())
                {
                    session.Dispose();
                }
                sessions.Clear();
                started = false;
            }
        }
    }
}
