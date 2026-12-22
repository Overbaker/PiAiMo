// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Text.RegularExpressions;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 能力登记的**时机**守卫。
    ///
    /// 🔴 **由一处真机缺陷催生**（2026-08-31 实测）：`CapabilityRegistry.Register` 原先写在
    /// `RhinoOperations.Host` / `GhOperations.Host` 的**惰性属性**里，于是登记发生在
    /// 「首次执行本插件的算子」而不是「插件加载」。实测序列：
    ///
    /// | 时刻 | `describe_capabilities` |
    /// |---|---|
    /// | GH 插件已加载、未跑过 GH 算子 | 44 条（只有 Rhino） |
    /// | 跑一条 `gh_get_document_info` 之后 | 76 条 |
    ///
    /// 汇总点报的成了「**已被用过**的插件」，而 `CapabilityRegistry` 自己的文档写的是
    /// 「每个插件在**加载时**把自己的目录登记进来」。**代码与它自己的文档矛盾，且没有测试会红。**
    ///
    /// 这条守卫用源码扫描把时机钉死。它只能守「登记写在哪」，守不了「登记是否真的发生」——
    /// 后者由 tasks 3.9 的真机冷启动验收覆盖（GH 未开时 lane 状态应为 NotAdvertised，
    /// 而不是「Rhino 报 44 条、GH 完全不存在」）。
    /// </summary>
    [Collection(CapabilityRegistryCollection.Name)]
    public class CapabilityRegistrationTimingGuardTests
    {
        [Theory]
        [InlineData(RepoProject.Rhino, "AiMoPlugin.cs", "Operations/RhinoOperations.cs")]
        [InlineData(RepoProject.Grasshopper, "AiMoAssemblyPriority.cs", "Operations/GhOperations.cs")]
        public void RegistrationHappensInTheLoadHookAndNotInTheLazyHost(
            RepoProject project, string loadHookFile, string operationsFile)
        {
            string hook = Read(project, loadHookFile);
            Assert.True(hook.Contains("RegisterCapabilities()", StringComparison.Ordinal),
                $"{loadHookFile} 没有在加载钩子里登记能力；登记会退回「首次执行时」，"
                + "症状是插件已加载而 describe_capabilities 看不见它");

            string operations = Read(project, operationsFile);
            Assert.True(operations.Contains("RegisterCapabilities", StringComparison.Ordinal),
                $"{operationsFile} 缺少 RegisterCapabilities —— 加载钩子没有可调的入口");

            // Host 的惰性属性体里不得再出现登记：那正是缺陷的原始形态。
            Match host = Regex.Match(
                operations,
                @"public static OperationHost<\w+> Host\s*\{.*?\n        \}",
                RegexOptions.Singleline);
            Assert.True(host.Success, $"{operationsFile} 里找不到 Host 属性，守卫需要跟着改");
            Assert.False(host.Value.Contains("CapabilityRegistry.Register", StringComparison.Ordinal),
                $"{operationsFile} 的 Host 惰性属性里又出现了 CapabilityRegistry.Register —— "
                + "登记会再次退回「首次执行时」");
        }

        /// <summary>
        /// 加载钩子可能被重复调用（Rhino 重载插件、GH 重扫库）。重复登记必须**幂等** ——
        /// 不能留下两份、也不能让并集里出现重复条目。
        /// </summary>
        [Fact]
        public void RepeatedRegistrationIsIdempotent()
        {
            const string key = "AiMo.Test.Idempotent";
            try
            {
                var catalog = new AiMo.Common.Operations.CapabilityCatalog
                {
                    Operations = Array.Empty<AiMo.Common.Operations.OperationDescriptor>(),
                    CatalogHash = "probe",
                };
                AiMo.Common.Operations.CapabilityRegistry.Register(key, () => catalog);
                int afterFirst = AiMo.Common.Operations.CapabilityRegistry.DescribeAll().Operations.Length;
                AiMo.Common.Operations.CapabilityRegistry.Register(key, () => catalog);
                AiMo.Common.Operations.CapabilityRegistry.Register(key, () => catalog);
                Assert.Equal(afterFirst, AiMo.Common.Operations.CapabilityRegistry.DescribeAll().Operations.Length);

                // 撤回一次就该彻底消失，不该因为登记了三次而留下残余。
                Assert.True(AiMo.Common.Operations.CapabilityRegistry.Unregister(key));
                Assert.False(AiMo.Common.Operations.CapabilityRegistry.Unregister(key));
            }
            finally
            {
                AiMo.Common.Operations.CapabilityRegistry.Unregister(key);
            }
        }

        /// <summary>
        /// GH 端点起不来时必须**撤回**登记。理由不对称：`describe_capabilities` 经 **Rhino** 的通道回答，
        /// 所以「GH 已登记但端点已死」是**可观测**的 —— 调用方会照着并集去调，然后在第二跳失败。
        /// 那比「看不见 GH」更坏。Rhino 侧没有这个窗口：它的 describe 也走自己的管道。
        /// </summary>
        [Fact]
        public void GrasshopperRetiresItsRegistrationWhenTheEndpointFailsToStart()
        {
            string source = Read(RepoProject.Grasshopper, "AiMoAssemblyPriority.cs");
            Assert.True(source.Contains("CapabilityRegistry.Unregister", StringComparison.Ordinal),
                "AiMoAssemblyPriority 没有在端点启动失败时撤回登记；"
                + "describe_capabilities 会列出一批调不动的 GH 算子");
        }

        static string Read(RepoProject project, string relativePath)
        {
            string path = Path.Combine(
                RepoLayout.DirectoryOf(project),
                relativePath.Replace('/', Path.DirectorySeparatorChar));
            Assert.True(File.Exists(path), $"缺少 {path}");
            return File.ReadAllText(path);
        }
    }
}
