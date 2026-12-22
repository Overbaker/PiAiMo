// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Compile
{
    /// <summary>
    /// 一次编译结果的缓存条目。成功与失败共享同一预算 —— 失败也值得缓存(避免反复编译同一段坏代码),
    /// 但活得短得多:外部程序集换掉之后,一条长寿的失败会把已经修好的编译一直挡在门外。
    /// </summary>
    public sealed record CompilationCacheEntry(CompiledResult Result, string Diagnostics)
    {
        public bool IsFailure => Result.IsUnset;
    }

    /// <summary>
    /// 编译缓存:有界、有过期、每键单飞。
    ///
    /// 现状是两个**无上限、无过期**的普通 <c>Dictionary</c>。一进程一调用时它们活一次就死,
    /// 所以既没暴露增长问题也没暴露并发问题;常驻进程里两者都会真的发生。
    /// </summary>
    public sealed class CompilationCache
    {
        public const int DefaultCapacity = 128;
        public static readonly TimeSpan DefaultSuccessLifetime = TimeSpan.FromMinutes(60);
        public static readonly TimeSpan DefaultFailureLifetime = TimeSpan.FromMinutes(5);

        readonly object gate = new object();
        readonly Dictionary<CompilationCacheKey, Slot> slots = new();
        readonly Dictionary<CompilationCacheKey, Task<CompilationCacheEntry>> singleFlight = new();
        readonly LinkedList<CompilationCacheKey> recency = new();
        readonly Func<DateTimeOffset> clock;

        public CompilationCache(
            int capacity = DefaultCapacity,
            TimeSpan? successLifetime = null,
            TimeSpan? failureLifetime = null,
            Func<DateTimeOffset>? clock = null)
        {
            if (capacity < 1) throw new ArgumentOutOfRangeException(nameof(capacity));

            Capacity = capacity;
            SuccessLifetime = successLifetime ?? DefaultSuccessLifetime;
            FailureLifetime = failureLifetime ?? DefaultFailureLifetime;
            this.clock = clock ?? (() => DateTimeOffset.UtcNow);
        }

        public int Capacity { get; }
        public TimeSpan SuccessLifetime { get; }
        public TimeSpan FailureLifetime { get; }

        public int Count { get { lock (gate) return slots.Count; } }

        /// <summary>
        /// 条目被淘汰或过期时触发,带上条目本身。产物回收据此判断「缓存已不再引用这一组」——
        /// 只给键的话,订阅方得自己再维护一张 键→产物组 的表,而那张表也需要一套同样的淘汰纪律。
        /// **恒在锁外触发**:订阅方要取自己的锁,在缓存锁内回调等于把两把锁的顺序焊死。
        /// </summary>
        public event Action<CompilationCacheKey, CompilationCacheEntry>? Evicted;

        sealed class Slot
        {
            public CompilationCacheEntry Entry = null!;
            public DateTimeOffset ExpiresAt;
            public LinkedListNode<CompilationCacheKey> Node = null!;
        }

        /// <summary>
        /// 取缓存;未命中则调 <paramref name="compile"/> 产出并存入。
        /// **每键单飞**:同键并发只有一个真的去编译,其余等它。编译抛异常(含取消)时
        /// SHALL NOT 留下条目 —— 否则一次取消会把「这段代码编不过」这个错误结论固化下来。
        /// </summary>
        public async Task<CompilationCacheEntry> GetOrAddAsync(
            CompilationCacheKey key, Func<Task<CompilationCacheEntry>> compile)
        {
            ArgumentNullException.ThrowIfNull(compile);

            CompilationCacheEntry? hit = null;
            Task<CompilationCacheEntry>? inFlight = null;
            List<(CompilationCacheKey Key, CompilationCacheEntry Entry)>? evicted;

            lock (gate)
            {
                evicted = EvictExpired();
                if (slots.TryGetValue(key, out Slot? slot))
                {
                    Touch(key, slot);
                    hit = slot.Entry;
                }
                else if (!singleFlight.TryGetValue(key, out inFlight))
                {
                    var source = new TaskCompletionSource<CompilationCacheEntry>(
                        TaskCreationOptions.RunContinuationsAsynchronously);
                    singleFlight[key] = source.Task;
                    _ = RunAsync(key, compile, source);
                    inFlight = source.Task;
                }
            }

            Notify(evicted);
            return hit ?? await inFlight!.ConfigureAwait(false);
        }

        async Task RunAsync(
            CompilationCacheKey key,
            Func<Task<CompilationCacheEntry>> compile,
            TaskCompletionSource<CompilationCacheEntry> source)
        {
            CompilationCacheEntry? entry = null;
            Exception? failure = null;
            try
            {
                entry = await compile().ConfigureAwait(false);
                Add(key, entry);
            }
            catch (Exception ex)
            {
                failure = ex;
            }

            // **先摘掉单飞记录,再唤醒等待者。**
            // 顺序反过来会开一道缝:等待者被唤醒(拿到的是取消异常)、回头重试,
            // 而那条已经失败的任务还挂在 singleFlight 里 —— 它于是一次次拿到同一个异常,
            // 把重试预算耗光,却一次真正的编译都没发起。
            lock (gate) singleFlight.Remove(key);

            if (failure != null) source.SetException(failure);
            else source.SetResult(entry!);
        }

        public bool TryGet(CompilationCacheKey key, out CompilationCacheEntry entry)
        {
            List<(CompilationCacheKey Key, CompilationCacheEntry Entry)>? evicted;
            bool found;
            lock (gate)
            {
                evicted = EvictExpired();
                found = slots.TryGetValue(key, out Slot? slot);
                if (found) Touch(key, slot!);
                entry = found ? slot!.Entry : null!;
            }
            Notify(evicted);
            return found;
        }

        public void Add(CompilationCacheKey key, CompilationCacheEntry entry)
        {
            ArgumentNullException.ThrowIfNull(entry);

            List<(CompilationCacheKey Key, CompilationCacheEntry Entry)>? evicted;
            lock (gate)
            {
                evicted = EvictExpired();
                if (slots.TryGetValue(key, out Slot? existing))
                {
                    recency.Remove(existing.Node);
                }

                var slot = new Slot
                {
                    Entry = entry,
                    ExpiresAt = clock() + (entry.IsFailure ? FailureLifetime : SuccessLifetime),
                    Node = recency.AddFirst(key),
                };
                slots[key] = slot;

                while (slots.Count > Capacity && recency.Last != null)
                {
                    CompilationCacheKey victim = recency.Last.Value;
                    recency.RemoveLast();
                    (evicted ??= new()).Add((victim, slots[victim].Entry));
                    slots.Remove(victim);
                }
            }
            Notify(evicted);
        }

        /// <summary>
        /// 丢掉一条已经不可用的条目。
        ///
        /// 用在一种具体情形上:缓存说命中了,但那一组产物已经被回收器摘走 ——
        /// 条目还在,它指向的文件已经不在。留着它只会让接下来每一次请求都命中同一条坏记录。
        ///
        /// **必须带上要丢的那一条**:在调用方从命中到发现失效的这段时间里,另一个调用方完全可能
        /// 已经为同一个键装上了一条**新的、好的**条目。只按键删会把那条新的删掉,
        /// 而它的产物此后再也等不到一次淘汰事件来解除缓存引用 —— 永久不可回收。
        /// 同理必须触发 <see cref="Evicted"/>:悄悄删掉等于把那一组的引用永远留在回收器眼里。
        /// </summary>
        public void Invalidate(CompilationCacheKey key, CompilationCacheEntry entry)
        {
            ArgumentNullException.ThrowIfNull(entry);

            lock (gate)
            {
                if (!slots.TryGetValue(key, out Slot? slot) || !ReferenceEquals(slot.Entry, entry)) return;
                recency.Remove(slot.Node);
                slots.Remove(key);
            }
            Evicted?.Invoke(key, entry);
        }

        void Touch(CompilationCacheKey key, Slot slot)
        {
            recency.Remove(slot.Node);
            slot.Node = recency.AddFirst(key);
        }

        List<(CompilationCacheKey Key, CompilationCacheEntry Entry)>? EvictExpired()
        {
            DateTimeOffset now = clock();
            List<CompilationCacheKey>? expired = null;
            foreach (KeyValuePair<CompilationCacheKey, Slot> pair in slots)
            {
                if (pair.Value.ExpiresAt <= now) (expired ??= new()).Add(pair.Key);
            }
            if (expired == null) return null;

            var evicted = new List<(CompilationCacheKey, CompilationCacheEntry)>(expired.Count);
            foreach (CompilationCacheKey key in expired)
            {
                Slot slot = slots[key];
                recency.Remove(slot.Node);
                slots.Remove(key);
                evicted.Add((key, slot.Entry));
            }
            return evicted;
        }

        void Notify(List<(CompilationCacheKey Key, CompilationCacheEntry Entry)>? evicted)
        {
            if (evicted == null) return;
            foreach ((CompilationCacheKey key, CompilationCacheEntry entry) in evicted)
            {
                Evicted?.Invoke(key, entry);
            }
        }
    }
}
