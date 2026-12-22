// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Threading;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 按 RunId 登记在飞 run 的取消源,供控制管道的 <c>CancelRun</c> 使用。
    ///
    /// 取消是**协作式**的:一次进行中的 RhinoCommon 调用或 GH 解算不可抢占,所以受理取消
    /// 只保证「后续阶段边界会看到取消」,不保证立刻停下 —— 响应码 <c>CancelAccepted</c> 字面如此。
    /// 登记/注销必须成对且幂等;注销按 RunId 匹配,迟到的注销不会误删新 run 的登记。
    ///
    /// 纯逻辑、无宿主依赖,两个插件共用一份。
    /// </summary>
    public sealed class RunCancellationRegistry
    {
        readonly object gate = new object();
        readonly Dictionary<Guid, CancellationTokenSource> sources = new Dictionary<Guid, CancellationTokenSource>();
        readonly Dictionary<Guid, LinkedListNode<Tombstone>> tombstones =
            new Dictionary<Guid, LinkedListNode<Tombstone>>();
        readonly LinkedList<Tombstone> cancellationOrder = new LinkedList<Tombstone>();
        readonly Func<DateTimeOffset> clock;
        static readonly TimeSpan TombstoneLifetime = TimeSpan.FromSeconds(60);
        const int TombstoneLimit = 4096;

        public RunCancellationRegistry(Func<DateTimeOffset>? clock = null)
        {
            this.clock = clock ?? (() => DateTimeOffset.UtcNow);
        }

        public IDisposable Register(Guid runId, CancellationTokenSource source)
        {
            if (source == null) throw new ArgumentNullException(nameof(source));
            bool cancelImmediately;
            lock (gate)
            {
                // Admission happens before target/lease validation. A rejected duplicate frame
                // must not replace (and then unregister) the original run's cancellation source.
                if (sources.ContainsKey(runId)) throw new DuplicateRunRegistrationException(runId);
                DateTimeOffset now = clock();
                PruneExpired(now);
                sources.Add(runId, source);
                cancelImmediately = tombstones.TryGetValue(runId, out LinkedListNode<Tombstone>? intent)
                    && intent.Value.ExpiresUtc > now;
                if (intent != null) RemoveTombstone(intent);
            }
            var registration = new Registration(this, runId, source);
            try
            {
                // Cancellation invokes arbitrary callbacks; never execute them while holding gate.
                if (cancelImmediately) CancelSource(source);
                return registration;
            }
            catch
            {
                registration.Dispose();
                throw;
            }
        }

        /// <summary>已登记则取消并返回 true；未知 RunId 返回 false，但有界保留取消意图供随后登记消费。</summary>
        public bool Cancel(Guid runId)
        {
            CancellationTokenSource? source;
            lock (gate)
            {
                DateTimeOffset now = clock();
                PruneExpired(now);
                if (!sources.TryGetValue(runId, out source))
                {
                    if (tombstones.TryGetValue(runId, out LinkedListNode<Tombstone>? previous))
                        RemoveTombstone(previous);
                    while (tombstones.Count >= TombstoneLimit)
                        RemoveTombstone(cancellationOrder.First!);
                    var intent = new Tombstone(runId, now.Add(TombstoneLifetime));
                    tombstones[runId] = cancellationOrder.AddLast(intent);
                    return false;
                }
            }
            return CancelSource(source);
        }

        static bool CancelSource(CancellationTokenSource source)
        {
            try
            {
                source.Cancel();
                return true;
            }
            catch (ObjectDisposedException)
            {
                // run 恰好在此刻收尾:与「找不到」对调用方是同一件事。
                return false;
            }
        }

        public int ActiveCount
        {
            get { lock (gate) { return sources.Count; } }
        }

        public int TombstoneCount
        {
            get
            {
                lock (gate)
                {
                    PruneExpired(clock());
                    return tombstones.Count;
                }
            }
        }

        void PruneExpired(DateTimeOffset now)
        {
            while (cancellationOrder.First != null && cancellationOrder.First.Value.ExpiresUtc <= now)
                RemoveTombstone(cancellationOrder.First);
        }

        void RemoveTombstone(LinkedListNode<Tombstone> intent)
        {
            tombstones.Remove(intent.Value.RunId);
            cancellationOrder.Remove(intent);
        }

        void Unregister(Guid runId, CancellationTokenSource source)
        {
            lock (gate)
            {
                if (sources.TryGetValue(runId, out CancellationTokenSource? current) && ReferenceEquals(current, source))
                {
                    sources.Remove(runId);
                }
            }
        }

        sealed class Registration : IDisposable
        {
            readonly RunCancellationRegistry owner;
            readonly Guid runId;
            readonly CancellationTokenSource source;
            int disposed;

            public Registration(RunCancellationRegistry owner, Guid runId, CancellationTokenSource source)
            {
                this.owner = owner;
                this.runId = runId;
                this.source = source;
            }

            public void Dispose()
            {
                if (Interlocked.Exchange(ref disposed, 1) != 0) return;
                owner.Unregister(runId, source);
            }
        }

        sealed class Tombstone
        {
            public Tombstone(Guid runId, DateTimeOffset expiresUtc)
            {
                RunId = runId;
                ExpiresUtc = expiresUtc;
            }

            public Guid RunId { get; }
            public DateTimeOffset ExpiresUtc { get; }
        }
    }
}
