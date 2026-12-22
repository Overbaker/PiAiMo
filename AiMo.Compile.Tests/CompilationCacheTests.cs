// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Xunit;
using AiMo.Compile;
using AiMo.Compile.Mode;

namespace AiMo.Compile.Tests
{
    /// <summary>
    /// 编译缓存键与缓存策略(块 C 3.1–3.4/3.12)。
    ///
    /// 先前的键是「脚本哈希 + 引用路径是否存在」的字符串拼接:不含任何宿主身份,
    /// 也抓不到「换掉一个路径、长度、时间戳都相同的程序集」。一进程一调用时缓存活一次就死,
    /// 所以这两个洞都没机会暴露;常驻进程里它们会变成「返回为另一个宿主编译的 DLL」。
    /// </summary>
    public class CompilationCacheTests
    {
        static CompileCodeUnit[] Units(string content) =>
            new[] { new CompileCodeUnit(content, "Script.cs") };

        static CompilationContext Context(string hostVersion, IEnumerable<string>? paths = null, bool langInCN = true) =>
            new CompilationContext(hostVersion, paths ?? Array.Empty<string>(), langInCN);

        static CompilationCacheKey Key(
            CompilationContext context,
            ScriptComplileMode mode = ScriptComplileMode.RhinoScript,
            string content = "class A {}",
            IReadOnlyList<string>? external = null) =>
            CompilationCacheKey.Create(context, mode, Units(content), external ?? Array.Empty<string>());

        [Fact]
        public void SameInputs_YieldTheSameKey()
        {
            Assert.Equal(Key(Context("8.0")), Key(Context("8.0")));
        }

        /// <summary>身份字段每次只改一个,键必须随之改变(PBT,块 C 3.12)。</summary>
        [Fact]
        public void EveryIdentityField_ChangesTheKey()
        {
            CompilationCacheKey baseline = Key(Context("8.0"));

            Assert.NotEqual(baseline, Key(Context("9.0")));
            Assert.NotEqual(baseline, Key(Context("8.0", langInCN: false)));
            Assert.NotEqual(baseline, Key(Context("8.0"), mode: ScriptComplileMode.GrasshopperScript));
            Assert.NotEqual(baseline, Key(Context("8.0"), content: "class B {}"));
        }

        /// <summary>
        /// 长度前缀消歧:字符串拼接下 ("ab","c") 与 ("a","bc") 会撞成同一个键。
        /// </summary>
        [Fact]
        public void SegmentBoundaries_AreUnambiguous()
        {
            var left = CompilationCacheKey.Create(
                Context("8.0"), ScriptComplileMode.RhinoScript,
                new[] { new CompileCodeUnit("ab", "c") }, Array.Empty<string>());
            var right = CompilationCacheKey.Create(
                Context("8.0"), ScriptComplileMode.RhinoScript,
                new[] { new CompileCodeUnit("a", "bc") }, Array.Empty<string>());

            Assert.NotEqual(left, right);
        }

        /// <summary>
        /// 宿主引用集是键的一部分 —— 这正是「返回为另一个宿主编译的 DLL」那个缺陷的堵口。
        /// </summary>
        [Fact]
        public void HostAssemblySet_IsPartOfTheKey()
        {
            string[] all = Directory.EnumerateFiles(AppContext.BaseDirectory, "*.dll")
                .OrderBy(p => p, StringComparer.OrdinalIgnoreCase).Take(4).ToArray();
            Assert.True(all.Length >= 2);

            Assert.NotEqual(Key(Context("8.0", all.Take(1))), Key(Context("8.0", all.Take(2))));
        }

        /// <summary>路径、长度、时间戳都不变但内容变了,键必须变。</summary>
        [Fact]
        public void ExternalReference_ContentChange_InvalidatesTheKey()
        {
            string directory = Directory.CreateTempSubdirectory("aimo-cache-key").FullName;
            try
            {
                string path = Path.Combine(directory, "external.dll");
                File.WriteAllBytes(path, new byte[] { 1, 2, 3, 4 });
                DateTime stamp = File.GetLastWriteTimeUtc(path);
                CompilationCacheKey before = Key(Context("8.0"), external: new[] { path });

                File.WriteAllBytes(path, new byte[] { 4, 3, 2, 1 });
                File.SetLastWriteTimeUtc(path, stamp);
                CompilationCacheKey after = Key(Context("8.0"), external: new[] { path });

                Assert.Equal(4, new FileInfo(path).Length);
                Assert.NotEqual(before, after);
            }
            finally
            {
                Directory.Delete(directory, recursive: true);
            }
        }

        [Fact]
        public void Cache_EvictsLeastRecentlyUsed_AtCapacity()
        {
            var cache = new CompilationCache(capacity: 2);
            var a = new CompilationCacheKey("a");
            var b = new CompilationCacheKey("b");
            var c = new CompilationCacheKey("c");

            cache.Add(a, Success("A"));
            cache.Add(b, Success("B"));
            Assert.True(cache.TryGet(a, out _));   // a 变成最近使用
            cache.Add(c, Success("C"));

            Assert.False(cache.TryGet(b, out _));
            Assert.True(cache.TryGet(a, out _));
            Assert.True(cache.TryGet(c, out _));
        }

        [Fact]
        public void Cache_ExpiresFailuresSoonerThanSuccesses()
        {
            DateTimeOffset now = new DateTimeOffset(2026, 7, 27, 0, 0, 0, TimeSpan.Zero);
            var cache = new CompilationCache(
                capacity: 8,
                successLifetime: TimeSpan.FromMinutes(60),
                failureLifetime: TimeSpan.FromMinutes(5),
                clock: () => now);

            var ok = new CompilationCacheKey("ok");
            var bad = new CompilationCacheKey("bad");
            cache.Add(ok, Success("ok"));
            cache.Add(bad, new CompilationCacheEntry(CompiledResult.Unset, "boom"));

            now = now.AddMinutes(10);

            Assert.True(cache.TryGet(ok, out _));
            Assert.False(cache.TryGet(bad, out _));
        }

        /// <summary>同键并发只编译一次 —— 否则常驻进程里一个热点脚本会被并发重复编译。</summary>
        [Fact]
        public async Task Cache_IsSingleFlightPerKey()
        {
            var cache = new CompilationCache();
            var key = new CompilationCacheKey("hot");
            int compiles = 0;
            var release = new TaskCompletionSource();

            Task<CompilationCacheEntry>[] callers = Enumerable.Range(0, 16)
                .Select(_ => cache.GetOrAddAsync(key, async () =>
                {
                    Interlocked.Increment(ref compiles);
                    await release.Task;
                    return Success("once");
                }))
                .ToArray();

            release.SetResult();
            await Task.WhenAll(callers);

            Assert.Equal(1, compiles);
        }

        /// <summary>编译抛异常(含取消)时不得留下条目 —— 否则一次取消会把结论固化成「编不过」。</summary>
        [Fact]
        public async Task Cache_DoesNotRetainEntriesForFailedCompilations()
        {
            var cache = new CompilationCache();
            var key = new CompilationCacheKey("cancelled");

            await Assert.ThrowsAsync<OperationCanceledException>(() =>
                cache.GetOrAddAsync(key, () => throw new OperationCanceledException()));

            Assert.False(cache.TryGet(key, out _));
            Assert.Equal(0, cache.Count);
        }

        /// <summary>
        /// 语言切换必须使键改变。只读模板块的文字随语言而变,而它们**会被编译进产物** ——
        /// 先前的键只哈希用户代码,于是切完语言重编同一段代码会命中旧键,拿到上一种语言的 DLL。
        /// 这里的键哈希的是**生成后的编译单元内容**,因此语言差异天然进入键。
        /// </summary>
        [Fact]
        public void LanguageChange_ChangesTheKey_ThroughGeneratedUnits()
        {
            ICompilerScript chinese = Scripts.SkillCodeParser.Parse(
                ProbeCode, ScriptComplileMode.RhinoScript, "", "", "", true);
            ICompilerScript english = Scripts.SkillCodeParser.Parse(
                ProbeCode, ScriptComplileMode.RhinoScript, "", "", "", false);

            var context = Context("8.0");
            var chineseKey = CompilationCacheKey.Create(
                context, ScriptComplileMode.RhinoScript, chinese.GetCodeForCompiler(), chinese.GetReferenceAssemblies());
            var englishKey = CompilationCacheKey.Create(
                context, ScriptComplileMode.RhinoScript, english.GetCodeForCompiler(), english.GetReferenceAssemblies());

            Assert.NotEqual(chineseKey, englishKey);
        }

        const string ProbeCode = """
using AiMoCore;

public class Script_Instance : CSharpScriptInstance
{
    public override ScriptReturnValue Main()
    {
        Print("cache key probe");
        return true;
    }
}
""";

        static CompilationCacheEntry Success(string name) =>
            new CompilationCacheEntry(new CompiledResult($"/tmp/{name}.dll", $"/tmp/{name}.pdb"), "");
    }
}
