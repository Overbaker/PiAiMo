// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Router.Core.Runs
{
    /// <summary>受理结果。四种情况必须分开 —— 合并任意两种都会让调用方做错事。</summary>
    public enum RouterAdmission
    {
        /// <summary>新 run,调用方负责执行它。</summary>
        Admitted = 0,

        /// <summary>同 RunId 同摘要:是一次重试。调用方**不再执行**,等/取既有那份终态。</summary>
        Duplicate = 1,

        /// <summary>同 RunId 但内容不同 —— RunId 被复用了。拒绝,不覆盖既有那次。</summary>
        DigestMismatch = 2,

        /// <summary>活跃上限已满。**不排队**:排队会把"忙"伪装成"慢"。</summary>
        Busy = 3,
    }

    /// <summary>
    /// 在飞与已终态 run 的有界注册表。
    ///
    /// 三个上限都不是装饰:活跃上限是背压(没有它,并发请求会把宿主与编译器一起压垮);
    /// 终态容量与保留期是常驻进程的生存条件(没有它们,一个跑了一周的 router 会握着一周的报告)。
    /// </summary>
    public sealed class RouterRunRegistry : IDisposable
    {
        public const int DefaultMaxActiveRuns = 16;
        public const int DefaultTerminalCapacity = 1024;
        public static readonly TimeSpan DefaultTerminalRetention = TimeSpan.FromMinutes(10);

        readonly object gate = new object();
        readonly Dictionary<Guid, RouterRunEntry> active = new();
        readonly Dictionary<Guid, RouterRunEntry> terminal = new();
        readonly LinkedList<Guid> terminalOrder = new();
        readonly Func<DateTimeOffset> clock;

        public RouterRunRegistry(
            int maxActiveRuns = DefaultMaxActiveRuns,
            int terminalCapacity = DefaultTerminalCapacity,
            TimeSpan? terminalRetention = null,
            Func<DateTimeOffset>? clock = null)
        {
            if (maxActiveRuns < 1) throw new ArgumentOutOfRangeException(nameof(maxActiveRuns));
            if (terminalCapacity < 1) throw new ArgumentOutOfRangeException(nameof(terminalCapacity));

            MaxActiveRuns = maxActiveRuns;
            TerminalCapacity = terminalCapacity;
            TerminalRetention = terminalRetention ?? DefaultTerminalRetention;
            this.clock = clock ?? (() => DateTimeOffset.UtcNow);
        }

        public int MaxActiveRuns { get; }
        public int TerminalCapacity { get; }
        public TimeSpan TerminalRetention { get; }

        public int ActiveCount { get { lock (gate) return active.Count; } }

        public int TerminalCount { get { lock (gate) { PruneTerminal(); return terminal.Count; } } }

        /// <summary>
        /// 受理一次 run。<paramref name="entry"/> 在 <see cref="RouterAdmission.Admitted"/> 与
        /// <see cref="RouterAdmission.Duplicate"/> 两种结果下都非空 —— 后者给的是既有那一条。
        /// </summary>
        public RouterAdmission TryAdmit(
            Guid runId, string requestDigest, CancellationToken routerStopping, out RouterRunEntry? entry)
        {
            lock (gate)
            {
                PruneTerminal();

                if (active.TryGetValue(runId, out RouterRunEntry? running))
                {
                    entry = running;
                    return Matches(running, requestDigest) ? RouterAdmission.Duplicate : RouterAdmission.DigestMismatch;
                }
                if (terminal.TryGetValue(runId, out RouterRunEntry? finished))
                {
                    entry = finished;
                    return Matches(finished, requestDigest) ? RouterAdmission.Duplicate : RouterAdmission.DigestMismatch;
                }
                if (active.Count >= MaxActiveRuns)
                {
                    entry = null;
                    return RouterAdmission.Busy;
                }

                entry = new RouterRunEntry(runId, requestDigest, clock(), routerStopping);
                active[runId] = entry;
                return RouterAdmission.Admitted;
            }
        }

        static bool Matches(RouterRunEntry entry, string digest) =>
            string.Equals(entry.RequestDigest, digest, StringComparison.Ordinal);

        /// <summary>把一条已发布终态的 run 从活跃挪到终态保留区。未终态的调用是编程错误。</summary>
        public void Retire(RouterRunEntry entry)
        {
            ArgumentNullException.ThrowIfNull(entry);
            if (!entry.IsTerminal)
            {
                throw new InvalidOperationException($"Run {entry.RunId} has no terminal report yet.");
            }

            lock (gate)
            {
                active.Remove(entry.RunId);
                if (terminal.ContainsKey(entry.RunId)) return;

                terminal[entry.RunId] = entry;
                terminalOrder.AddLast(entry.RunId);
                PruneTerminal();
            }
        }

        public RouterRunEntry? Find(Guid runId)
        {
            lock (gate)
            {
                PruneTerminal();
                if (active.TryGetValue(runId, out RouterRunEntry? running)) return running;
                return terminal.TryGetValue(runId, out RouterRunEntry? finished) ? finished : null;
            }
        }

        /// <summary>关停时取全部在飞 run,用于「拒新连接 → 排空在飞 → 退出」。</summary>
        public RouterRunEntry[] ActiveRuns()
        {
            lock (gate) return active.Values.ToArray();
        }

        /// <summary>按容量与保留期裁剪终态区。**必须在持锁时调用**。</summary>
        void PruneTerminal()
        {
            DateTimeOffset cutoff = clock() - TerminalRetention;

            while (terminalOrder.First != null)
            {
                Guid oldest = terminalOrder.First.Value;
                bool overCapacity = terminal.Count > TerminalCapacity;
                bool expired = terminal.TryGetValue(oldest, out RouterRunEntry? entry)
                    && (entry.CompletedUtc ?? entry.StartedUtc) <= cutoff;

                if (!overCapacity && !expired) break;

                terminalOrder.RemoveFirst();
                if (terminal.Remove(oldest, out RouterRunEntry? removed)) removed.Dispose();
            }
        }

        public void Dispose()
        {
            lock (gate)
            {
                foreach (RouterRunEntry entry in active.Values) entry.Dispose();
                foreach (RouterRunEntry entry in terminal.Values) entry.Dispose();
                active.Clear();
                terminal.Clear();
                terminalOrder.Clear();
            }
        }
    }
}
