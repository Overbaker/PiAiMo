// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using Xunit;
using AiMo.Core.Hosting;
using AiMo.TestSupport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 脚本基类继承链守卫。
    ///
    /// 🔴 **由一次真实回归催生**（2026-08-30 在 windows-test-host 上由 5.8 抓到）:M2 把
    /// <c>ScriptInstanceBase</c> 从两个宿主各一份合并进 <c>AiMo.Core</c> 之后,
    /// 宿主握手上报的引用集里仍然只有 <c>.rhp</c>/<c>.gha</c> 自己 —— 于是**每一段用户脚本**
    /// 都以 <c>CS0012 ... 'ScriptInstanceBase' is defined in an assembly that is not referenced</c> 编不过。
    ///
    /// 从 M2 起一直如此，全仓 1,100 个测试无一发现:没有任何用例「拿真实宿主引用集去编一段用户脚本」。
    /// 本机也补不上那种用例（跑不了 Rhino）。所以这里退一步守两件**本机能守**的事：
    /// ① 继承链遍历本身正确；② 两个宿主确实在用它，而不是又把某个程序集硬编码进去。
    /// </summary>
    public class ScriptBaseChainGuardTests
    {
        abstract class Base { }
        abstract class Middle : Base { }
        sealed class Leaf : Middle { }

        [Fact]
        public void TheChainWalkStopsAtObjectAndCoversEveryLevel()
        {
            string[] chain = HostRuntimeProbe.ScriptBaseChainAssemblies(typeof(Leaf)).ToArray();

            // 三层都在同一个程序集里，所以路径会重复三次 —— 这正是它没有提前停下的证据。
            Assert.Equal(3, chain.Length);
            Assert.All(chain, path => Assert.Equal(typeof(Leaf).Assembly.Location, path));

            // object 不入列:它的程序集属于核心 BCL，由 CoreAssemblyPaths 负责。
            Assert.Empty(HostRuntimeProbe.ScriptBaseChainAssemblies(typeof(object)));
        }

        /// <summary>
        /// 两个宿主的引用集上报**必须经继承链**，不得再把某个程序集的名字写死。
        ///
        /// 硬编码 <c>AiMo.Core</c> 也能修好眼下这次，但下一次基类搬家会在完全相同的位置再犯 ——
        /// 而症状同样是「每段脚本都编不过」，且同样没有测试会红。
        /// </summary>
        [Theory]
        [InlineData(RepoProject.Rhino, "Main/RhinoBridgeInfo.cs")]
        [InlineData(RepoProject.Grasshopper, "Pipeline/GrasshopperBridgeInfo.cs")]
        public void BothHostsReportTheScriptBaseChain(RepoProject project, string relativePath)
        {
            string path = Path.Combine(RepoLayout.DirectoryOf(project), relativePath.Replace('/', Path.DirectorySeparatorChar));
            Assert.True(File.Exists(path), $"缺少 {path}");

            string source = File.ReadAllText(path);
            Assert.True(source.Contains("ScriptBaseChainAssemblies", StringComparison.Ordinal),
                $"{relativePath} 没有经 HostRuntimeProbe.ScriptBaseChainAssemblies 上报脚本基类继承链");
        }

        /// <summary>
        /// 用户脚本**直接命名**的类型必须留在 <c>AiMoCore</c> 命名空间里。
        ///
        /// 🔴 第二次由 5.8 抓到的回归:M2 合并 <c>ScriptReturnValue</c> 时把命名空间一并统一成了
        /// <c>AiMo.Core.ScriptInstance</c>，于是每一段已有的用户脚本都以 CS0246 编不过。
        /// M2 的判据「拆工程不动命名空间，合并才改调用方」本身没错 ——
        /// 错在漏算了一类调用方:**用户脚本不在仓里，改了没有任何测试会红**。
        ///
        /// 这条守卫就是那一类调用方在仓内的替身。脚本直接命名的类型只有三个:
        /// 两个宿主各自的脚本基类(本就在 AiMoCore)与本类型。清单只可缩短，
        /// 且缩短前必须先改 SKILL.md 并接受既有脚本失效。
        /// </summary>
        [Fact]
        public void TypesUserScriptsNameStayInTheAiMoCoreNamespace()
        {
            Assert.Equal("AiMoCore", typeof(AiMoCore.ScriptReturnValue).Namespace);
        }
    }
}
