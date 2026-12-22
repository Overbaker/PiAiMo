// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 目标租约登记表。不变量:同一 <see cref="TargetKey"/> 任意时刻 ≤1 有效 lease;
    /// 释放需 key + runId 双匹配(防 ABA:旧 run 的迟到释放不会误放新 run 的 lease)。获取/释放幂等且线程安全。
    ///
    /// 排队(host-integration 2.1 / target-session「GH 目标 lease 原子性」):带取消令牌的
    /// <see cref="TryAcquire(TargetKey, Guid, DateTimeOffset, RunTerminationFence, CancellationToken, out TargetLease?, out string?)"/>
    /// 在持有者围栏未完成时**按到达顺序**等待,最长为构造时给定的排队上限;上限为零(默认)时行为与立即拒绝相同。
    /// 同一键上有人排队时,任何获取(包括不排队的那一种)都不得插队。
    /// </summary>
    public sealed class TargetLeaseRegistry
    {
        readonly object _gate = new object();
        readonly Dictionary<TargetKey, TargetLease> _leases = new Dictionary<TargetKey, TargetLease>();
        readonly Dictionary<TargetKey, LinkedList<Waiter>> _queues = new Dictionary<TargetKey, LinkedList<Waiter>>();
        /// <summary>每个键当前挂了完成回调的持有者围栏;同一围栏只挂一次,避免等待者一多回调成堆。</summary>
        readonly Dictionary<TargetKey, RunTerminationFence> _watched = new Dictionary<TargetKey, RunTerminationFence>();
        readonly Func<DateTimeOffset> _clock;
        readonly TimeSpan _queueWait;

        public TargetLeaseRegistry()
            : this(null)
        {
        }

        public TargetLeaseRegistry(Func<DateTimeOffset>? clock)
            : this(clock, TimeSpan.Zero)
        {
        }

        /// <param name="queueWait">
        /// 排队获取的最长等待。GH 宿主按规范给 120 秒;零表示不排队(竞争者立即得到忙)。
        /// </param>
        public TargetLeaseRegistry(Func<DateTimeOffset>? clock, TimeSpan queueWait)
        {
            if (queueWait < TimeSpan.Zero || queueWait.TotalMilliseconds > int.MaxValue)
                throw new ArgumentOutOfRangeException(nameof(queueWait));
            _clock = clock ?? (() => DateTimeOffset.UtcNow);
            _queueWait = queueWait;
        }

        /// <summary>排队获取的最长等待(构造时给定)。</summary>
        public TimeSpan QueueWait => _queueWait;

        sealed class Waiter
        {
            public Waiter(Guid runId, DateTimeOffset deadlineUtc, RunTerminationFence fence)
            {
                RunId = runId;
                DeadlineUtc = deadlineUtc;
                Fence = fence;
            }

            public readonly Guid RunId;
            public readonly DateTimeOffset DeadlineUtc;
            public readonly RunTerminationFence Fence;
            public readonly TaskCompletionSource<bool> Settled =
                new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            public LinkedListNode<Waiter>? Node;
            public TargetLease? Lease;
            public string? Refusal;

            public bool IsSettled => Settled.Task.IsCompleted;

            public void Settle(TargetLease? lease, string? refusal)
            {
                Lease = lease;
                Refusal = refusal;
                Settled.TrySetResult(true);
            }
        }

        public bool TryAcquire(TargetKey key, Guid runId, DateTimeOffset deadlineUtc,
            RunTerminationFence terminationFence, out TargetLease? lease)
        {
            if (terminationFence == null) throw new ArgumentNullException(nameof(terminationFence));
            lock (_gate)
            {
                DateTimeOffset now = _clock();
                if (deadlineUtc <= now)
                {
                    // 已过期的 deadline 不可获取(RequestExpired 语义),避免立即失效的 lease。
                    lease = null;
                    return false;
                }
                // 有人排队时不插队:先到的等待者先得。
                if (HasWaiters_NoLock(key)) { lease = null; return false; }
                return TryTakeFree_NoLock(key, runId, deadlineUtc, terminationFence, out lease);
            }
        }

        /// <summary>
        /// 排队获取。目标空闲且无人排队时立即获得;否则按到达顺序等待持有者的终止围栏,最长 <see cref="QueueWait"/>。
        /// 返回 false 时 <paramref name="refusal"/> 为错误码:等满仍未获得 → <see cref="SkillErrorCodes.TargetAiMoGHBusy"/>;
        /// 截止时间已过 → <see cref="SkillErrorCodes.RequestExpired"/>;宿主关闭时被逐出队列 → <see cref="SkillErrorCodes.HostTerminated"/>。
        /// 等待中 <paramref name="cancellationToken"/> 被取消时立即出队并抛 <see cref="OperationCanceledException"/>,
        /// 不改变其他等待者的顺序,也不留下租约。
        /// </summary>
        public bool TryAcquire(TargetKey key, Guid runId, DateTimeOffset deadlineUtc,
            RunTerminationFence terminationFence, CancellationToken cancellationToken,
            out TargetLease? lease, out string? refusal)
        {
            if (terminationFence == null) throw new ArgumentNullException(nameof(terminationFence));
            cancellationToken.ThrowIfCancellationRequested();
            Waiter waiter;
            lock (_gate)
            {
                if (deadlineUtc <= _clock())
                {
                    lease = null;
                    refusal = SkillErrorCodes.RequestExpired;
                    return false;
                }
                if (!HasWaiters_NoLock(key) && TryTakeFree_NoLock(key, runId, deadlineUtc, terminationFence, out lease))
                {
                    refusal = null;
                    return true;
                }
                if (_queueWait <= TimeSpan.Zero)
                {
                    lease = null;
                    refusal = SkillErrorCodes.TargetAiMoGHBusy;
                    return false;
                }
                waiter = new Waiter(runId, deadlineUtc, terminationFence);
                if (!_queues.TryGetValue(key, out LinkedList<Waiter>? queue))
                    _queues[key] = queue = new LinkedList<Waiter>();
                waiter.Node = queue.AddLast(waiter);
                // 持有者可能在入队前一刻已经终止:立刻泵一次,而不是等一个已经发生过的完成事件。
                Pump_NoLock(key);
            }

            bool signalled;
            try
            {
                signalled = waiter.Settled.Task.Wait((int)_queueWait.TotalMilliseconds, cancellationToken);
            }
            catch (OperationCanceledException)
            {
                lock (_gate)
                {
                    if (!waiter.IsSettled)
                    {
                        Dequeue_NoLock(key, waiter);
                        waiter.Settle(null, SkillErrorCodes.ExecutionCancelled);
                    }
                    else if (waiter.Lease != null
                        && _leases.TryGetValue(key, out TargetLease? granted) && ReferenceEquals(granted, waiter.Lease))
                    {
                        // 取消与授予同时发生:本 run 不会再开始任何工作,授予的租约当场撤回并交给下一位。
                        _leases.Remove(key);
                    }
                    Pump_NoLock(key);
                }
                throw;
            }

            lock (_gate)
            {
                if (!signalled && !waiter.IsSettled)
                {
                    Dequeue_NoLock(key, waiter);
                    waiter.Settle(null, SkillErrorCodes.TargetAiMoGHBusy);
                    Pump_NoLock(key);
                }
                lease = waiter.Lease;
                refusal = lease == null ? waiter.Refusal ?? SkillErrorCodes.TargetAiMoGHBusy : null;
                return lease != null;
            }
        }

        /// <summary>
        /// 宿主关闭:把当前所有排队者以 <see cref="SkillErrorCodes.HostTerminated"/> 逐出(不授予任何租约)。
        /// 只作用于此刻在队列里的等待者;持有中的租约不受影响,仍由各自的终止围栏决定。
        /// </summary>
        public void RejectWaiters()
        {
            lock (_gate)
            {
                foreach (LinkedList<Waiter> queue in _queues.Values)
                    foreach (Waiter waiter in queue)
                        waiter.Settle(null, SkillErrorCodes.HostTerminated);
                _queues.Clear();
                _watched.Clear();
            }
        }

        /// <summary>当前在排队的等待者总数(观测用)。</summary>
        public int WaitingCount
        {
            get
            {
                lock (_gate)
                {
                    int count = 0;
                    foreach (LinkedList<Waiter> queue in _queues.Values) count += queue.Count;
                    return count;
                }
            }
        }

        bool HasWaiters_NoLock(TargetKey key) =>
            _queues.TryGetValue(key, out LinkedList<Waiter>? queue) && queue.Count > 0;

        bool TryTakeFree_NoLock(TargetKey key, Guid runId, DateTimeOffset deadlineUtc,
            RunTerminationFence terminationFence, out TargetLease? lease)
        {
            if (_leases.TryGetValue(key, out TargetLease? existing))
            {
                // Deadline and cancellation do not prove that non-preemptible host work stopped.
                if (!existing.TerminationFence.IsCompleted)
                {
                    lease = null;
                    return false;
                }
                _leases.Remove(key);
            }
            lease = new TargetLease(key, runId, deadlineUtc, terminationFence);
            _leases[key] = lease;
            return true;
        }

        void Dequeue_NoLock(TargetKey key, Waiter waiter)
        {
            if (waiter.Node?.List != null) waiter.Node.List.Remove(waiter.Node);
            if (_queues.TryGetValue(key, out LinkedList<Waiter>? queue) && queue.Count == 0)
            {
                _queues.Remove(key);
                _watched.Remove(key);
            }
        }

        /// <summary>
        /// 队首能拿就给队首;拿不到就在当前持有者的围栏上挂一次回调,围栏完成时再泵。
        /// 截止时间已过的队首以 <see cref="SkillErrorCodes.RequestExpired"/> 出队,不占位。
        /// </summary>
        void Pump_NoLock(TargetKey key)
        {
            while (_queues.TryGetValue(key, out LinkedList<Waiter>? queue) && queue.First != null)
            {
                if (_leases.TryGetValue(key, out TargetLease? holder) && !holder.TerminationFence.IsCompleted)
                {
                    Watch_NoLock(key, holder.TerminationFence);
                    return;
                }
                Waiter head = queue.First.Value;
                Dequeue_NoLock(key, head);
                if (head.DeadlineUtc <= _clock())
                {
                    head.Settle(null, SkillErrorCodes.RequestExpired);
                    continue;
                }
                TryTakeFree_NoLock(key, head.RunId, head.DeadlineUtc, head.Fence, out TargetLease? granted);
                head.Settle(granted, null);
            }
        }

        void Watch_NoLock(TargetKey key, RunTerminationFence fence)
        {
            if (_watched.TryGetValue(key, out RunTerminationFence? current) && ReferenceEquals(current, fence)) return;
            _watched[key] = fence;
            _ = fence.Completion.ContinueWith(_ =>
            {
                lock (_gate)
                {
                    if (_watched.TryGetValue(key, out RunTerminationFence? watched) && ReferenceEquals(watched, fence))
                        _watched.Remove(key);
                    Pump_NoLock(key);
                }
                // 不内联:围栏恰好在挂回调前完成时,内联执行会在持锁的泵循环里重入自身。
            }, CancellationToken.None, TaskContinuationOptions.None, TaskScheduler.Default);
        }

        /// <summary>仅在 key + runId 匹配且宿主工作已终止时释放；过早或迟到的释放均不会绕过围栏。</summary>
        public bool Release(TargetKey key, Guid runId)
        {
            lock (_gate)
            {
                if (_leases.TryGetValue(key, out TargetLease? existing) && existing.RunId == runId
                    && existing.TerminationFence.IsCompleted)
                {
                    _leases.Remove(key);
                    return true;
                }
                return false;
            }
        }

        /// <summary>
        /// 目标注销时回收已经终止的租约。注销不能证明在飞的文档工作已结束。
        /// </summary>
        public bool ReleaseKey(TargetKey key)
        {
            lock (_gate)
            {
                return _leases.TryGetValue(key, out TargetLease? existing)
                    && existing.TerminationFence.IsCompleted && _leases.Remove(key);
            }
        }

        /// <summary>宿主关闭时只回收已终止的租约；仍有工作票据的租约继续互斥。</summary>
        public void ReleaseAll()
        {
            lock (_gate)
            {
                var terminated = new List<TargetKey>();
                foreach (KeyValuePair<TargetKey, TargetLease> entry in _leases)
                    if (entry.Value.TerminationFence.IsCompleted) terminated.Add(entry.Key);
                foreach (TargetKey key in terminated) _leases.Remove(key);
            }
        }

        /// <summary>
        /// 与 TryAcquire 共用可观察终止判据，围栏未完成即仍持有，与时钟无关。
        /// </summary>
        public bool IsHeld(TargetKey key)
        {
            lock (_gate)
            {
                return _leases.TryGetValue(key, out TargetLease? existing) && !existing.TerminationFence.IsCompleted;
            }
        }

        public int ActiveCount
        {
            get
            {
                lock (_gate)
                {
                    return _leases.Count;
                }
            }
        }
    }
}
