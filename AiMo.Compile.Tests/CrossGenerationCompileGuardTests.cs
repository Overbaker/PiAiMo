// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using AiMo.Common.Execution;
using AiMo.Compile;
using AiMo.TestSupport;
using Xunit;

namespace AiMo.Compile.Tests
{
    /// <summary>
    /// 跨代编译的两条通道必须**同样**处理核心 BCL 引用集。
    ///
    /// 🔴 存在的理由是一次真机故障（2026-09-02，windows-test-host，Rhino 7.38）：
    /// Router 侧早已把宿主上报的核心引用集传进 <see cref="CompilationContext"/> 并在跨代时拦下
    /// （`RouterExecutionService.cs:313-327`），而**编辑器侧只传了前三个参数** ——
    /// 后两个用默认值 null/Unknown，于是 <see cref="CompilationContext.CoreReferenceSource"/>
    /// 恒为 <c>CompilerProcessFallback</c>，编译器拿编辑器自己的 .NET 8 底座去编 net48 宿主的脚本。
    /// 症状：「编译耗时 0.4 秒」成功，运行期
    /// <c>Could not load file or assembly 'System.Private.CoreLib, Version=8.0.0.0'</c>。
    ///
    /// **编译成功而装载失败** —— 没有任何编译期测试能发现它，因为编译确实是绿的。
    /// 这条守卫盯的是那个不变量本身：跨代 + 宿主没报 ⇒ 必须判定为「不可编译」。
    /// </summary>
    public class CrossGenerationCompileGuardTests
    {
        static CompilationContext Context(HostRuntimeFlavor runtime, params string[] coreAssemblies) =>
            new CompilationContext("8.0", Array.Empty<string>(), false,
                coreAssemblies.Length == 0 ? null : coreAssemblies, runtime);

        /// <summary>宿主没上报 ⇒ 来源是编译方自己的进程，无论宿主是哪一代。</summary>
        [Theory]
        [InlineData(HostRuntimeFlavor.NetFramework48)]
        [InlineData(HostRuntimeFlavor.NetCore8)]
        [InlineData(HostRuntimeFlavor.Unknown)]
        public void MissingHostCoreSet_FallsBackToCompilerProcess(HostRuntimeFlavor runtime)
        {
            Assert.Equal(CoreReferenceSource.CompilerProcessFallback, Context(runtime).CoreReferenceSource);
        }

        /// <summary>
        /// **跨代 + 回落 = 必须拦下。** 这是两条通道共有的判据，各自的调用点都照它做决定：
        /// Router 报 `HostReferenceSetUnavailable`，编辑器让 `Init` 失败。
        /// 任何一处漏掉，产出的就是一个编译全绿、装载即炸的 DLL。
        /// </summary>
        [Fact]
        public void Net48HostWithoutCoreSet_IsUnusableForCompilation()
        {
            CompilationContext context = Context(HostRuntimeFlavor.NetFramework48);

            bool mustRefuse = context.CoreReferenceSource == CoreReferenceSource.CompilerProcessFallback
                && context.HostRuntime == HostRuntimeFlavor.NetFramework48;

            Assert.True(mustRefuse,
                "net48 宿主未上报核心引用集时，两条通道都必须拒绝编译而不是回落到自己的 .NET 8 底座。");
        }

        /// <summary>宿主报了就用宿主的 —— 这才是唯一正确的来源。</summary>
        [Fact]
        public void HostReportedCoreSet_IsUsed()
        {
            string real = typeof(object).Assembly.Location;
            Assert.True(File.Exists(real));

            CompilationContext context = Context(HostRuntimeFlavor.NetFramework48, real);

            Assert.Equal(CoreReferenceSource.Host, context.CoreReferenceSource);
            Assert.Contains(real, context.HostCoreAssemblyPaths, StringComparer.OrdinalIgnoreCase);
        }

        /// <summary>
        /// **两条通道都必须消费这个标志。** 源码级检查：`CoreReferenceSource` 至少要在
        /// Router 的执行服务与编辑器的入口各出现一次。
        /// 先前编辑器侧一处都没有，而没有任何测试会因此变红 —— 这条就是补上那个缺口。
        /// </summary>
        public static IEnumerable<object[]> CompileEntryPoints() => new[]
        {
            new object[] { RepoProject.RouterCore, new[] { "RouterExecutionService.cs" } },
            new object[] { RepoProject.Editor, new[] { "Entrance", "AiMoProgram.cs" } },
        };

        [Theory]
        [MemberData(nameof(CompileEntryPoints))]
        public void BothCompileEntryPoints_ConsultCoreReferenceSource(RepoProject project, string[] segments)
        {
            // 路径经 RepoLayout 解析,不写死工程目录名 —— 否则改名时本守卫会与真缺陷一起变红,
            // 而两者无法区分（RepoLayoutGuardTests 就是盯这个的）。
            string full = RepoLayout.PathOf(project, segments);
            string shown = RepoLayout.RelativePathOf(project, segments);
            Assert.True(File.Exists(full), $"文件不在预期位置: {full}");

            string text = File.ReadAllText(full);
            Assert.True(text.Contains("CoreReferenceSource"),
                $"{shown} 没有检查 CoreReferenceSource —— 跨代编译会静默回落到编译方自己的底座，"
                + "产出编译全绿、装载即炸的 DLL。");
            Assert.True(text.Contains("HostCoreAssemblyPaths") || text.Contains("CoreAssemblyPaths"),
                $"{shown} 没有把宿主上报的核心引用集传进 CompilationContext。");
        }
    }
}
