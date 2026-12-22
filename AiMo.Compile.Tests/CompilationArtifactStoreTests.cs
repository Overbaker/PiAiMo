// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using Xunit;
using AiMo.Compile;

namespace AiMo.Compile.Tests
{
    /// <summary>
    /// 产物按组回收(块 C 3.5–3.11/3.13)。
    ///
    /// 先前只有「按龄删除」,且唯一调用方是交互式编辑器 —— 纯 agent 的机器上产物**从不清理**。
    /// 一旦 Router 也参与清理,两者会并发操作同一目录,只按龄判断就可能删掉对方正要装载的 DLL。
    /// 所以这里的断言重心不是"删得干净",而是**绝不删在用的**。
    /// </summary>
    public class CompilationArtifactStoreTests : IDisposable
    {
        readonly string root = Directory.CreateTempSubdirectory("aimo-artifacts").FullName;
        DateTimeOffset now = new DateTimeOffset(2026, 7, 27, 0, 0, 0, TimeSpan.Zero);

        public void Dispose()
        {
            if (Directory.Exists(root)) Directory.Delete(root, recursive: true);
        }

        CompilationArtifactStore NewStore() => new CompilationArtifactStore(
            root,
            minimumAge: TimeSpan.FromMinutes(10),
            quarantine: TimeSpan.FromMinutes(10),
            orphanAge: TimeSpan.FromHours(24),
            clock: () => now);

        CompiledResult WriteGroup(string name)
        {
            string dll = Path.Combine(root, name + ".dll");
            File.WriteAllText(dll, "dll");
            File.WriteAllText(Path.Combine(root, name + ".pdb"), "pdb");
            File.WriteAllText(Path.Combine(root, name + ".GHScriptSource"), "gh");
            return new CompiledResult(dll, Path.Combine(root, name + ".pdb"));
        }

        bool GroupExists(string name) => File.Exists(Path.Combine(root, name + ".dll"));

        [Fact]
        public void ActiveLease_BlocksReclamation()
        {
            var store = NewStore();
            CompiledResult result = WriteGroup("held");
            CompilationLease lease = store.Register(result, cacheReferenced: false);

            now = now.AddHours(1);
            store.Sweep();

            Assert.True(GroupExists("held"));

            lease.Dispose();
            store.Sweep();
            Assert.False(GroupExists("held"));
        }

        [Fact]
        public void CacheReference_BlocksReclamation_UntilEvicted()
        {
            var store = NewStore();
            CompiledResult result = WriteGroup("cached");
            store.Register(result, cacheReferenced: true).Dispose();

            now = now.AddHours(1);
            store.Sweep();
            Assert.True(GroupExists("cached"));

            store.OnCacheEvicted("cached");
            store.Sweep();
            Assert.False(GroupExists("cached"));
        }

        /// <summary>
        /// **被占用的组必须留到下一轮,不能被弃掉。**
        ///
        /// 这不是罕见路径,而是真机上的常态:产物是宿主**加载**的程序集,只要 Rhino 还开着就一直
        /// 持有独占句柄(2026-07-28 实测,随机抽 6 个产物 DLL 全部被锁)。
        /// 先前 <c>Sweep</c> 先把组从跟踪表摘掉、再删文件,而删除失败是静默的 ——
        /// 于是这一组既没被删,也不再被跟踪,此后只能落进 <c>SweepOrphans</c> 的 **24 小时**门槛。
        /// 症状:真机上产物目录连续 34 分钟纹丝不动(342 组),跨过了全部三个触发条件。
        /// </summary>
        [Fact]
        public void UndeletableGroup_StaysTracked_AndIsRetriedOnTheNextSweep()
        {
            var store = NewStore();
            CompiledResult result = WriteGroup("stuck");
            store.Register(result, cacheReferenced: false).Dispose();
            now = now.AddHours(1);

            // 真机上让删除失败的是「宿主握着这个程序集」。**失败的原因与被测契约无关** ——
            // 契约是「删不掉就得留在跟踪表里等下一轮」—— 但两个平台得用各自的杠杆:
            // Windows 上独占句柄即可挡住删除;Unix 的 unlink 看的是**目录**写权限而非文件句柄,
            // 所以那边要撤掉目录的写位。
            int reclaimed;
            using (BlockDeletion())
            {
                reclaimed = store.Sweep();
                Assert.True(GroupExists("stuck"));
                // 报数也必须诚实:一次什么都没删成的清扫不能报成满载而归。
                Assert.Equal(0, reclaimed);
            }

            // **同一个 store 的下一轮**就该收掉它。这一条同时证明它仍被跟踪:
            // 若已被摘出跟踪表,它只能走孤儿清扫,而那要求文件龄超过 24 小时 —— 这里远没到,
            // 于是返回值会是 0 而不是 1。
            reclaimed = store.Sweep();
            Assert.False(GroupExists("stuck"));
            Assert.Equal(1, reclaimed);
        }

        /// <summary>让这一组的文件删不掉,直到返回值被释放。</summary>
        IDisposable BlockDeletion()
        {
            if (OperatingSystem.IsWindows())
            {
                return File.Open(Path.Combine(root, "stuck.dll"),
                    FileMode.Open, FileAccess.ReadWrite, FileShare.None);
            }

            UnixFileMode original = File.GetUnixFileMode(root);
            File.SetUnixFileMode(root, original & ~UnixFileMode.UserWrite);
            return new Restore(() => File.SetUnixFileMode(root, original));
        }

        sealed class Restore : IDisposable
        {
            readonly Action undo;
            public Restore(Action undo) => this.undo = undo;
            public void Dispose() => undo();
        }

        /// <summary>年轻的组不删 —— 宿主可能才刚拿到路径还没装载完。</summary>
        [Fact]
        public void YoungGroup_IsNotReclaimed()
        {
            var store = NewStore();
            store.Register(WriteGroup("fresh"), cacheReferenced: false).Dispose();

            now = now.AddMinutes(1);
            store.Sweep();

            Assert.True(GroupExists("fresh"));
        }

        /// <summary>
        /// 断管无终态:进隔离期。关键在于**隔离把回收推到年龄阈值之后** ——
        /// 断管往往发生在执行已经跑了一会儿之时,那时只看年龄早就够删了。
        /// </summary>
        [Fact]
        public void Quarantine_ExtendsSurvivalBeyondTheAgeThreshold()
        {
            var store = NewStore();
            store.Register(WriteGroup("broken"), cacheReferenced: false);

            // 年龄阈值已满足:此刻若无隔离,下一次清扫就会删掉它。
            now = now.AddMinutes(11);
            store.QuarantineGroup("broken");

            store.Sweep();
            Assert.True(GroupExists("broken"));

            now = now.AddMinutes(11);
            store.Sweep();
            Assert.False(GroupExists("broken"));
        }

        /// <summary>孤儿(本进程没跟踪)只在足够老时删 —— 年轻的很可能属于另一个在跑的进程。</summary>
        [Fact]
        public void Orphans_AreReclaimedOnlyWhenOldEnough()
        {
            var store = NewStore();
            WriteGroup("orphan");

            store.Sweep();
            Assert.True(GroupExists("orphan"));

            File.SetCreationTimeUtc(Path.Combine(root, "orphan.dll"), now.UtcDateTime.AddDays(-2));
            store.Sweep();
            Assert.False(GroupExists("orphan"));
        }

        [Fact]
        public void DiscardPartial_RemovesTheWholeGroupImmediately()
        {
            var store = NewStore();
            CompiledResult result = WriteGroup("partial");

            store.DiscardPartial(result.DllPath);

            Assert.False(GroupExists("partial"));
            Assert.False(File.Exists(Path.Combine(root, "partial.pdb")));
            Assert.False(File.Exists(Path.Combine(root, "partial.GHScriptSource")));
        }

        /// <summary>
        /// 回收安全(PBT,块 C 3.13):随机交错派发/命中/完成/回收 tick。
        /// 任何一次「持有凭据期间产物消失」即证伪 —— 那正是真实故障的形态。
        /// </summary>
        [Theory]
        [InlineData(200)]
        [InlineData(800)]
        public async Task Reclamation_NeverRemovesAnArtifactUnderLease(int operations)
        {
            var store = NewStore();
            var random = new Random(20260727);
            var failures = new List<string>();
            var gate = new object();

            for (int i = 0; i < 12; i++) WriteGroup($"g{i}");
            now = now.AddHours(1);

            await Task.WhenAll(Enumerable.Range(0, operations).Select(index => Task.Run(() =>
            {
                int slot;
                bool sweep;
                lock (gate)
                {
                    slot = random.Next(0, 12);
                    sweep = random.Next(0, 4) == 0;
                }

                if (sweep)
                {
                    store.Sweep();
                    return;
                }

                string name = $"g{slot}";
                if (!File.Exists(Path.Combine(root, name + ".dll"))) return;

                using CompilationLease lease = store.Register(
                    new CompiledResult(Path.Combine(root, name + ".dll"), ""), cacheReferenced: false);

                // 持有凭据期间产物必须一直在 —— 这是执行侧真正依赖的那条保证。
                if (!File.Exists(lease.Result.DllPath))
                {
                    lock (gate) failures.Add($"{name} vanished while leased");
                }
            })));

            Assert.Empty(failures);
        }
    }
}
