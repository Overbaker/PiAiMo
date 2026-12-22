// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.CodeAnalysis;
using Xunit;
using AiMo.Compile;
using AiMo.Compile.Hosting;
using AiMo.Compile.CodeScripts.Analysis;
using AiMo.Compile.CodeScripts.Init;
using AiMo.Common.Transport;

namespace AiMo.Compile.Tests
{
    /// <summary>
    /// 宿主专属状态必须是调用作用域的(块 B 2.1–2.5/2.13/2.14)。
    ///
    /// 这些断言存在的理由是一个**正确性**缺陷而非卫生问题:宿主引用集与宿主版本原先是进程级可变静态,
    /// 由每次握手写入。一进程一调用时无害;常驻进程并发时,请求 A 装入的引用集会被请求 B 覆盖,
    /// 而 A 随后新建的编译器快照到的是 B 的引用集 —— **编译会通过,装载才出错**,
    /// 错因指向完全错误的位置,而且不会有任何一条现有断言变红。
    /// </summary>
    public class CompilationContextTests
    {
        /// <summary>取本进程目录下真实存在的程序集当作「宿主引用集」——上下文会按 File.Exists 过滤。</summary>
        static string[] RealAssemblies(int skip, int take) =>
            Directory.EnumerateFiles(AppContext.BaseDirectory, "*.dll")
                .OrderBy(path => path, StringComparer.OrdinalIgnoreCase)
                .Skip(skip)
                .Take(take)
                .ToArray();

        static IReadOnlyCollection<string> DisplayPaths(IEnumerable<MetadataReference> references) =>
            references.Select(reference => reference.Display ?? "").ToHashSet(StringComparer.OrdinalIgnoreCase);

        [Fact]
        public void Normalization_DropsMissingPaths_AndIsOrderStable()
        {
            string[] real = RealAssemblies(0, 3);
            Assert.True(real.Length >= 2, "Need at least two real assemblies beside the test binary.");

            var forward = new CompilationContext("8.0", real.Concat(new[] { "", "  ", Path.Combine(AppContext.BaseDirectory, "no-such.dll") }), true);
            var reversed = new CompilationContext("8.0", real.Reverse(), true);

            Assert.Equal(real.Length, forward.HostAssemblyPaths.Length);
            Assert.Equal(forward.HostAssemblyPaths, reversed.HostAssemblyPaths);
        }

        [Fact]
        public void Normalization_Deduplicates()
        {
            string[] real = RealAssemblies(0, 2);
            var context = new CompilationContext("8.0", real.Concat(real).Concat(real), true);
            Assert.Equal(real.Length, context.HostAssemblyPaths.Length);
        }

        /// <summary>
        /// 上下文隔离(PBT,块 B 2.14)。两组互不相交的引用集并发解析:
        /// **减去共享的运行时核心引用集之后**,每个上下文解析出的必须恰好是它自己的那一组。
        ///
        /// 必须先减基线:核心引用集是当前运行时的 TPA,它本就包含测试输出目录下的程序集,
        /// 直接比对会让两个方向同时"看起来借用了对方",从而把测试写成永远失败的样子。
        /// </summary>
        [Theory]
        [InlineData(8)]
        [InlineData(64)]
        public async Task ConcurrentContexts_ResolveExactlyTheirOwnReferences(int rounds)
        {
            string[] left = RealAssemblies(0, 3);
            string[] right = RealAssemblies(3, 3);
            Assert.NotEmpty(left);
            Assert.NotEmpty(right);
            Assert.Empty(left.Intersect(right, StringComparer.OrdinalIgnoreCase));

            var leftContext = new CompilationContext("host-left", left, true);
            var rightContext = new CompilationContext("host-right", right, false);
            var runtimeCore = DisplayPaths(
                ReferenceAssemblis.GetDefaultAssemblies(new CompilationContext("", Array.Empty<string>(), true)));

            var failures = new List<string>();
            var gate = new object();

            var jitter = new Random(20260727);

            // 一个编译器同时服务两个宿主 —— 这正是常驻 router 的形态。
            // 每次调用自带上下文,故两条请求不共享任何宿主专属状态。
            var compiler = new RhinoScriptsCompiler();
            var script = new StubScript();

            await Task.WhenAll(Enumerable.Range(0, rounds * 2).Select(index => Task.Run(() =>
            {
                CompilationContext mine = index % 2 == 0 ? leftContext : rightContext;

                // 交错调用并抖动时序:先前的缺陷正是「装引用集」与「编译器快照引用集」
                // 这两步之间被另一个请求插入,所以必须让这个窗口真的被撑开。
                int delay;
                lock (gate) delay = jitter.Next(0, 3);
                if (delay > 0) Thread.Sleep(delay);

                string[] hostSpecific = DisplayPaths(compiler.GetAllReference(script, mine))
                    .Where(path => !runtimeCore.Contains(path))
                    .OrderBy(path => path, StringComparer.OrdinalIgnoreCase)
                    .ToArray();
                string[] expected = mine.HostAssemblyPaths
                    .Where(path => !runtimeCore.Contains(path))
                    .ToArray();

                if (!hostSpecific.SequenceEqual(expected, StringComparer.OrdinalIgnoreCase))
                {
                    lock (gate)
                    {
                        failures.Add(
                            $"{mine.HostVersion}: expected [{string.Join(", ", expected)}] " +
                            $"but resolved [{string.Join(", ", hostSpecific)}]");
                    }
                }
            })));

            Assert.Empty(failures);
        }

        /// <summary>
        /// 引用集只由**本次调用**的上下文决定。同一个编译器实例先后面对两个宿主,
        /// 后一次调用不得改变前一次已解析出的引用集 —— 编译器不该有"当前宿主"这种状态。
        /// </summary>
        [Fact]
        public void Compiler_ResolvesReferencesFromThePerCallContext()
        {
            var compiler = new RhinoScriptsCompiler();
            var script = new StubScript();
            var hostA = new CompilationContext("host-a", RealAssemblies(0, 3), true);
            var hostB = new CompilationContext("host-b", RealAssemblies(3, 3), false);

            IReadOnlyCollection<string> beforeB = DisplayPaths(compiler.GetAllReference(script, hostA));
            _ = compiler.GetAllReference(script, hostB);
            IReadOnlyCollection<string> afterB = DisplayPaths(compiler.GetAllReference(script, hostA));

            Assert.Equal(beforeB.OrderBy(x => x), afterB.OrderBy(x => x));
            Assert.All(hostA.HostAssemblyPaths, path => Assert.Contains(path, afterB));
        }

        /// <summary>只提供编译器需要的最小面:引用集解析不看代码内容。</summary>
        sealed class StubScript : ICompilerScript
        {
            public string GetScriptHash() => "";
            public string GetReferenceExistedChangedHash() => "";
            public CompileCodeUnit[] GetCodeForCompiler() => new[] { new CompileCodeUnit("class C {}", "stub.cs") };
            public string[] GetReferenceAssemblies() => Array.Empty<string>();
            public void OnCompileSuccess(CompiledResult result) { }
        }

        /// <summary>
        /// 逐条具名的豁免。**不放宽守卫,而是要求每个例外写出理由** ——
        /// 反射看不出「这个可变静态是被 Interlocked 保护的」与「这个是裸的」的区别,
        /// 而放宽判据会把两者一起放过去。
        /// </summary>
        static readonly IReadOnlyDictionary<string, string> AllowedMutableStatics =
            new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["ExampleInitCodes.rhinoCursor"] = "每 lane 一个游标,只经 Interlocked.Increment 推进",
                ["ExampleInitCodes.grasshopperCursor"] = "同上",
            };

        /// <summary>
        /// 守卫(块 B 2.13):这些类型不得再持有**未加保护的**可变静态状态。
        /// 静态可变状态在一进程一调用的模型下无害,所以它不会被任何行为测试抓住 ——
        /// 只有结构性断言能挡住回潮。
        ///
        /// 判据是「字段可否重新赋值」。`static readonly` 的可变容器(如按绝对路径为键的
        /// DocumentationProviders 缓存)按设计放行:它们不会让请求串味,其无界增长由块 C 收口。
        /// </summary>
        [Theory]
        [InlineData(typeof(ServerHelper))]
        [InlineData(typeof(ReferenceAssemblis))]
        [InlineData(typeof(SyntaxConverter))]
        [InlineData(typeof(RhinoScriptsCompiler))]
        [InlineData(typeof(ExampleInitCodes))]
        [InlineData(typeof(UsingFixLibrary))]
        [InlineData(typeof(ControlJson))]
        [InlineData(typeof(ControlPipeProtocol))]
        public void GuardedTypes_HaveNoMutableStaticState(Type type)
        {
            string[] mutableFields = type
                .GetFields(BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic)
                .Where(field => !field.IsInitOnly && !field.IsLiteral)
                .Select(field => $"{type.Name}.{field.Name}")
                .Where(name => !AllowedMutableStatics.ContainsKey(name))
                .ToArray();

            string[] settableProperties = type
                .GetProperties(BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic)
                .Where(property => property.SetMethod != null)
                .Select(property => $"{type.Name}.{property.Name}")
                .Where(name => !AllowedMutableStatics.ContainsKey(name))
                .ToArray();

            Assert.True(
                mutableFields.Length == 0 && settableProperties.Length == 0,
                $"{type.Name} still carries process-global mutable state: " +
                $"fields [{string.Join(", ", mutableFields)}], properties [{string.Join(", ", settableProperties)}]. " +
                "若确属安全,请连同理由加入 AllowedMutableStatics。");
        }
    }
}
