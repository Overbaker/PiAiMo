// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;
using AiMo.Compile;
using AiMo.Compile.Mode;
using AiMo.Common.Execution;

namespace AiMo.Compile.Tests
{
    /// <summary>
    /// M4 的两条守卫。它们保护的是同一条不变量：**编译期核心 BCL 必须与宿主那一代同源**。
    ///
    /// 这条不变量本身在本机无法端到端验证（跑不了 Rhino），所以守卫只能钉住
    /// 「两代之间必须可分辨」这一层——但那恰好是缺陷真正会溜过去的地方：
    /// 从前 `RuntimeCorePaths()` 恒取**编译方自己进程**的 TPA，给 Rhino 8 编时碰巧同代所以一直没症状。
    /// </summary>
    public class HostRuntimeFlavorGuardTests
    {
        static readonly string[] SomeRealAssemblies = AppDomain.CurrentDomain
            .GetAssemblies()
            .Where(a => !a.IsDynamic && !string.IsNullOrEmpty(a.Location))
            .Select(a => a.Location)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .OrderBy(x => x, StringComparer.OrdinalIgnoreCase)
            .Take(3)
            .ToArray();

        static CompilationContext Context(
            HostRuntimeFlavor runtime, IEnumerable<string>? core = null) =>
            new CompilationContext("8.0", SomeRealAssemblies, true, core, runtime);

        static CompilationCacheKey Key(CompilationContext context) =>
            CompilationCacheKey.Create(
                context, ScriptComplileMode.RhinoScript,
                new[] { new CompileCodeUnit("a.cs", "class A {}") },
                Array.Empty<string>());

        /// <summary>
        /// P8：同一段代码、同一份宿主 SDK，给两代宿主必须产出**不同**的缓存键。
        ///
        /// 少了这一维，换代之后会命中上一代的陈旧产物——而那个产物在新宿主里装不上，
        /// 症状出现在装载期、错因指向别处。
        /// </summary>
        [Fact]
        public void SameCode_ForDifferentHostGenerations_YieldsDifferentCacheKeys()
        {
            CompilationCacheKey net48 = Key(Context(HostRuntimeFlavor.NetFramework48, SomeRealAssemblies));
            CompilationCacheKey net8 = Key(Context(HostRuntimeFlavor.NetCore8, SomeRealAssemblies));

            Assert.NotEqual(net48, net8);
        }

        /// <summary>核心引用集本身也进键：换了底座就是另一次编译，哪怕代次相同。</summary>
        [Fact]
        public void SameGeneration_WithADifferentCoreSet_YieldsADifferentCacheKey()
        {
            CompilationCacheKey full = Key(Context(HostRuntimeFlavor.NetCore8, SomeRealAssemblies));
            CompilationCacheKey trimmed = Key(Context(HostRuntimeFlavor.NetCore8, SomeRealAssemblies.Take(2)));

            Assert.NotEqual(full, trimmed);
        }

        /// <summary>
        /// P7 的前半：宿主没上报核心引用集时，上下文必须**自己说出来**是回落。
        /// 静默回落正是这条缺陷此前一直无症状的原因。
        /// </summary>
        [Fact]
        public void WithoutAHostReportedCoreSet_TheContextSaysItFellBack()
        {
            Assert.Equal(
                CoreReferenceSource.CompilerProcessFallback,
                Context(HostRuntimeFlavor.NetFramework48).CoreReferenceSource);

            Assert.Equal(
                CoreReferenceSource.Host,
                Context(HostRuntimeFlavor.NetCore8, SomeRealAssemblies).CoreReferenceSource);
        }

        /// <summary>
        /// P7 的后半：宿主报了核心集时，编译引用集必须**用它**，而不是编译方自己进程的底座。
        ///
        /// 判据是「宿主报的那几个确实在结果里，且结果里没有编译方 TPA 独有的那些」——
        /// 只断言前者不足以证伪：两份并集起来同样能让前者成立。
        /// </summary>
        [Fact]
        public void WhenTheHostReportsACoreSet_TheCompilerUsesItInsteadOfItsOwn()
        {
            CompilationContext hostReported = Context(HostRuntimeFlavor.NetCore8, SomeRealAssemblies);
            var resolved = new HashSet<string>(
                ReferenceAssemblis.GetDefaultAssemblies(hostReported).Select(r => r.Display ?? ""),
                StringComparer.OrdinalIgnoreCase);

            foreach (string path in hostReported.HostCoreAssemblyPaths)
            {
                Assert.Contains(path, resolved);
            }

            // 编译方自己的 TPA 有约两百个程序集；宿主只报了三个。
            // 若回落集也被并进来，这里会看到远多于宿主报的那批。
            var ownTpa = new HashSet<string>(
                AiMo.Compile.Compilation.SkillCompilationReferences.RuntimeCorePaths(),
                StringComparer.OrdinalIgnoreCase);
            string[] leaked = resolved
                .Where(path => ownTpa.Contains(path) && !hostReported.HostCoreAssemblyPaths.Contains(path))
                .ToArray();

            Assert.True(leaked.Length == 0,
                "宿主已上报核心引用集，编译方自己的底座却仍被并进来: " + string.Join(", ", leaked.Take(5)));
        }
    }
}
