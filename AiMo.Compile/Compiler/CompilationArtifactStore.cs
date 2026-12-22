// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO;

namespace AiMo.Compile
{
    /// <summary>
    /// 产物引用凭据。**DLL 路径进入执行请求之前必须先持有它**,并持有到宿主给出终态报告为止。
    /// 没有这道凭据,回收器无从知道「这个 DLL 正要被装载」——而按龄删除恰恰会在慢启动的宿主上踩中。
    /// </summary>
    public sealed class CompilationLease : IDisposable
    {
        readonly CompilationArtifactStore? store;
        int released;

        internal CompilationLease(CompilationArtifactStore? store, string artifactGroup, CompiledResult result, string diagnostics)
        {
            this.store = store;
            ArtifactGroup = artifactGroup;
            Result = result;
            Diagnostics = diagnostics;
        }

        /// <summary>
        /// 编译失败的凭据。**失败也是一个值,不是异常** —— 它要带着诊断原样进终态报告,
        /// 而异常会在中途被翻译成自然语言,把稳定码丢掉。失败没有产物,故不引用任何组。
        /// </summary>
        public static CompilationLease Failed(string diagnostics) =>
            new CompilationLease(null, "", CompiledResult.Unset, diagnostics ?? "");

        /// <summary>产物组标识 = 同一基名的 .dll/.pdb/.GHScriptSource 共有的那个名字。</summary>
        public string ArtifactGroup { get; }

        public CompiledResult Result { get; }

        /// <summary>编译诊断。成功时为空。</summary>
        public string Diagnostics { get; }

        /// <summary>本次是否直接命中缓存(没有真的跑一次 Roslyn)。编辑器据此决定要不要显示编译耗时。</summary>
        public bool ServedFromCache { get; internal set; }

        public bool Succeeded => !Result.IsUnset;

        /// <summary>
        /// 会话断了、没等到终态。把这一组送进隔离期,并**就地消耗掉本凭据** ——
        /// 隔离本身已经放掉了这一张,之后再 <see cref="Dispose"/> 一次就是对同一张凭据释放两遍。
        /// 现在只持有一张,所以底层的下限保护掩盖了它;将来一组多张时它会真的少算。
        /// </summary>
        public void Quarantine()
        {
            if (Interlocked.Exchange(ref released, 1) != 0) return;
            store?.QuarantineGroup(ArtifactGroup);
        }

        public void Dispose()
        {
            if (Interlocked.Exchange(ref released, 1) != 0) return;
            store?.Release(ArtifactGroup);
        }
    }

    /// <summary>
    /// 编译产物的按组回收。
    ///
    /// 取代 <c>PathManager.ClearCaches</c> 的「只按龄删」:那个策略的唯一调用方是交互式编辑器,
    /// 于是**纯 agent 使用的机器上产物从不被清理**;而一旦 Router 也参与清理,两者会并发操作同一目录,
    /// 只按龄判断就可能删掉对方正要装载的 DLL。
    ///
    /// 以**组**为单位:同一 GUID 基名的全部文件同生共死,不逐文件独立删除。
    /// </summary>
    public sealed class CompilationArtifactStore
    {
        public static readonly TimeSpan DefaultMinimumAge = TimeSpan.FromMinutes(10);
        public static readonly TimeSpan DefaultQuarantine = TimeSpan.FromMinutes(10);
        public static readonly TimeSpan DefaultOrphanAge = TimeSpan.FromHours(24);

        static readonly string[] GroupExtensions = { ".dll", ".pdb", ".GHScriptSource" };

        readonly object gate = new object();
        readonly Dictionary<string, GroupState> groups = new(StringComparer.OrdinalIgnoreCase);
        readonly Func<DateTimeOffset> clock;

        public CompilationArtifactStore(
            string root,
            TimeSpan? minimumAge = null,
            TimeSpan? quarantine = null,
            TimeSpan? orphanAge = null,
            Func<DateTimeOffset>? clock = null)
        {
            Root = root ?? throw new ArgumentNullException(nameof(root));
            MinimumAge = minimumAge ?? DefaultMinimumAge;
            QuarantinePeriod = quarantine ?? DefaultQuarantine;
            OrphanAge = orphanAge ?? DefaultOrphanAge;
            this.clock = clock ?? (() => DateTimeOffset.UtcNow);
        }

        public string Root { get; }
        public TimeSpan MinimumAge { get; }
        public TimeSpan QuarantinePeriod { get; }
        public TimeSpan OrphanAge { get; }

        sealed class GroupState
        {
            public int ActiveLeases;
            public bool CacheReferenced;
            public DateTimeOffset CreatedAt;
            public DateTimeOffset? QuarantinedUntil;
        }

        /// <summary>登记一组新产物并立刻取一张凭据。缓存引用与执行凭据是两条独立的引用。</summary>
        public CompilationLease Register(CompiledResult result, bool cacheReferenced)
        {
            string group = GroupOf(result.DllPath);
            if (group.Length == 0)
            {
                // 没有产物就没有组可跟踪。用 "" 建一条会让一次编译失败在表里留一个永不消失的空组。
                return CompilationLease.Failed("");
            }
            lock (gate)
            {
                if (!groups.TryGetValue(group, out GroupState? state))
                {
                    state = new GroupState { CreatedAt = clock() };
                    groups[group] = state;
                }
                state.CacheReferenced |= cacheReferenced;
                state.ActiveLeases++;
                return new CompilationLease(this, group, result, "");
            }
        }

        /// <summary>
        /// 为已缓存的产物取一张**执行**凭据。凭据只在这一组**确实还被缓存引用着**时才发得出来。
        ///
        /// 这道检查是缓存命中与取凭据之间那道缝的唯一防线:
        /// 调用方从缓存拿到条目、在 await 处让出,期间容量淘汰清掉了缓存引用、清扫删掉了文件;
        /// 它回来后若还能拿到一张"记账用"的凭据,就会把一个已经不存在的 DLL 路径交给宿主。
        /// 拿不到就是拿不到 —— 调用方据此当作未命中,重编一次。
        ///
        /// 刻意不带 <c>cacheReferenced</c>:缓存引用归缓存,执行凭据归调用方;
        /// 在这里顺手把它打回 true,会让一条已被淘汰的条目"复活"成缓存仍在引用。
        /// </summary>
        public bool TryAcquire(CompiledResult result, out CompilationLease lease)
        {
            string group = GroupOf(result.DllPath);
            lock (gate)
            {
                if (group.Length == 0 || !groups.TryGetValue(group, out GroupState? state) || !state.CacheReferenced)
                {
                    lease = CompilationLease.Failed("");
                    return false;
                }
                state.ActiveLeases++;
                lease = new CompilationLease(this, group, result, "");
                return true;
            }
        }

        /// <summary>
        /// 某一组可能变得可回收了(最后一张凭据放掉,或缓存不再引用它)。
        /// **恒在锁外触发** —— 订阅方通常会立刻回头调 <see cref="Sweep"/>,那要重新取这把锁。
        /// </summary>
        public event Action<string>? BecameReclaimable;

        internal void Release(string group)
        {
            bool idle = false;
            lock (gate)
            {
                if (!groups.TryGetValue(group, out GroupState? state)) return;
                if (state.ActiveLeases > 0) state.ActiveLeases--;
                idle = state.ActiveLeases == 0;
            }
            if (idle) BecameReclaimable?.Invoke(group);
        }

        /// <summary>
        /// 会话中断、没等到终态报告。此时**无从知道宿主是否已经装载了这个 DLL**,
        /// 故不立即回收,而是进隔离期 —— 立即删除会在宿主刚装载完的瞬间抽掉它的文件。
        /// </summary>
        public void QuarantineGroup(string group)
        {
            lock (gate)
            {
                if (!groups.TryGetValue(group, out GroupState? state)) return;
                state.QuarantinedUntil = clock() + QuarantinePeriod;
                if (state.ActiveLeases > 0) state.ActiveLeases--;
            }
        }

        /// <summary>缓存条目被淘汰或过期 —— 缓存这一路的引用没了。</summary>
        public void OnCacheEvicted(string group)
        {
            lock (gate)
            {
                if (!groups.TryGetValue(group, out GroupState? state)) return;
                state.CacheReferenced = false;
            }
            BecameReclaimable?.Invoke(group);
        }

        /// <summary>
        /// 可删条件必须**全部**成立:缓存不再引用、活跃凭据为 0、隔离期已过、组龄达标。
        /// 少任何一条都可能删掉正在用的文件。
        /// </summary>
        public bool IsReclaimable(string group)
        {
            lock (gate) return IsReclaimableLocked(group);
        }

        /// <summary>**必须持锁调用。**</summary>
        bool IsReclaimableLocked(string group)
        {
            if (!groups.TryGetValue(group, out GroupState? state)) return true;

            DateTimeOffset now = clock();
            return !state.CacheReferenced
                && state.ActiveLeases == 0
                && (state.QuarantinedUntil == null || state.QuarantinedUntil <= now)
                && now - state.CreatedAt >= MinimumAge;
        }

        /// <summary>
        /// 清扫一轮:回收已跟踪且可删的组,再回收未跟踪且足够老的孤儿组。返回删除的组数。
        ///
        /// 「判定可删」与「从表里摘掉」必须在**同一个临界区**内完成。
        /// 先判定、放锁、再删文件的写法留了一道缝:另一条线程恰好在这道缝里为同一组取到凭据,
        /// 于是清扫删掉的正是它刚刚宣称要装载的那个 DLL。摘掉之后再删文件是安全的 ——
        /// 此后任何 <see cref="TryAcquire"/> 都会因为这一组不再被跟踪而失败,调用方转去重编。
        /// </summary>
        public int Sweep()
        {
            string[] doomed;
            var detached = new Dictionary<string, GroupState>(StringComparer.Ordinal);
            lock (gate)
            {
                doomed = groups.Keys.Where(IsReclaimableLocked).ToArray();
                foreach (string group in doomed)
                {
                    detached[group] = groups[group];
                    groups.Remove(group);
                }
            }

            int deleted = 0;
            List<string>? stuck = null;
            foreach (string group in doomed)
            {
                if (DeleteGroupFiles(group)) deleted++;
                else (stuck ??= new List<string>()).Add(group);
            }

            // **删不掉的必须放回跟踪表。** 上面刚把它从表里摘掉,而 <see cref="DeleteGroupFiles"/>
            // 在文件被占用时是静默失败的 —— 它的注释说「留到下一轮」,但摘掉之后就没有下一轮了:
            // 此后这一组只能落进 <see cref="SweepOrphans"/>,而那条要等满 24 小时。
            // 这不是罕见情况:产物是被宿主**加载**的程序集,只要 Rhino 还开着就一直占用
            // (真机实测 6/6 个产物 DLL 都持有独占句柄),于是回收在实践中一个文件也删不掉。
            // 放回去不会重新打开装载之门:这一组能进 doomed 就说明 CacheReferenced 已为 false,
            // 而 TryAcquire 正是以它为前提,所以调用方照旧会去重编。
            if (stuck != null)
            {
                lock (gate)
                {
                    foreach (string group in stuck)
                    {
                        if (!groups.ContainsKey(group)) groups[group] = detached[group];
                    }
                }
            }

            // 只数**真的删掉了的**。原来返回 doomed.Length,于是回收器的 GroupsReclaimed
            // 会把一次什么都没删成的清扫报成满载而归。
            return deleted + SweepOrphans();
        }

        /// <summary>
        /// 未被本进程跟踪的组:可能来自崩溃的前任 router,也可能来自编辑器。
        /// 只删足够老的 —— 年轻的孤儿很可能属于另一个正在运行的进程。
        /// </summary>
        int SweepOrphans()
        {
            if (!Directory.Exists(Root)) return 0;

            DateTimeOffset cutoff = clock() - OrphanAge;
            int removed = 0;

            foreach (string group in EnumerateGroupsOnDisk())
            {
                lock (gate)
                {
                    if (groups.ContainsKey(group)) continue;
                }
                string probe = Path.Combine(Root, group + ".dll");
                if (!File.Exists(probe)) continue;
                if (File.GetCreationTimeUtc(probe) > cutoff.UtcDateTime) continue;

                DeleteGroupFiles(group);
                removed++;
            }
            return removed;
        }

        /// <summary>编译失败或取消留下的半成品。在任何路径被交给宿主之前删掉。</summary>
        public void DiscardPartial(string dllPath)
        {
            if (string.IsNullOrWhiteSpace(dllPath)) return;
            string group = GroupOf(dllPath);
            lock (gate) groups.Remove(group);
            DeleteGroupFiles(group);
        }

        IEnumerable<string> EnumerateGroupsOnDisk()
        {
            if (!Directory.Exists(Root)) yield break;
            foreach (string path in Directory.EnumerateFiles(Root, "*.dll"))
            {
                yield return Path.GetFileNameWithoutExtension(path);
            }
        }

        /// <summary>
        /// 删一组的全部文件。返回**是否全部删成**:被占用不是错误(强行删才是),
        /// 但调用方必须知道这一组还在盘上,否则它会以为清扫已经完成。
        /// </summary>
        bool DeleteGroupFiles(string group)
        {
            bool allGone = true;
            foreach (string extension in GroupExtensions)
            {
                string path = Path.Combine(Root, group + extension);
                try
                {
                    if (File.Exists(path)) File.Delete(path);
                }
                catch (IOException)
                {
                    allGone = false;
                }
                catch (UnauthorizedAccessException)
                {
                    allGone = false;
                }
            }
            return allGone;
        }

        static string GroupOf(string dllPath) =>
            string.IsNullOrWhiteSpace(dllPath) ? "" : Path.GetFileNameWithoutExtension(dllPath);
    }
}
