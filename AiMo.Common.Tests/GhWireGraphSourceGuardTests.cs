// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 在线连线拓扑路径的源码守卫（tasks 5.5、5.7、5.9）。
    ///
    /// 这些性质没法用单元测试证明——跑它需要一个真实的 Grasshopper 文档，
    /// 而那要开 Rhino。扫源码挡不住所有写法，但挡得住最可能发生的那一种：
    /// 后来者为了"让数据新一点"顺手加一句解算。
    /// </summary>
    public class GhWireGraphSourceGuardTests
    {
        static readonly string RepoRoot = RepoLayout.Root;

        static string OperationSource =>
            RepoLayout.PathOf(RepoProject.Grasshopper, "Operations", "GhWireGraphOperations.cs");

        /// <summary>
        /// 5.5：取一张拓扑图不得改变文档的解算状态。让"读"变成"写"，
        /// 用户不但看不见是谁干的，还会把随之而来的重算归咎于自己刚才的操作。
        /// </summary>
        [Theory]
        [InlineData("NewSolution")]
        [InlineData("ScheduleSolution")]
        [InlineData("ExpireSolution")]
        [InlineData("ExpireSolutionObject")]
        [InlineData("CollectData")]
        [InlineData("ComputeData")]
        public void TheOnlinePathNeverTriggersASolution(string forbidden)
        {
            Assert.DoesNotContain(forbidden + "(", File.ReadAllText(OperationSource), StringComparison.Ordinal);
        }

        /// <summary>
        /// 5.7：handler 只能返回脱附 DTO。宿主类型逃出 UI 线程调用之后，
        /// 它的任何属性访问都在别的线程上发生——那是 GH 明确不支持的，
        /// 而失败形态是偶发的、与当时画布状态相关的怪异行为，极难回溯。
        /// </summary>
        [Fact]
        public void TheHandlerReturnsADetachedContractTypeRatherThanAHostType()
        {
            string source = File.ReadAllText(OperationSource);

            Assert.Contains("Add<NoParameters, WireGraphResult>", source, StringComparison.Ordinal);
            Assert.DoesNotContain("static GH_Document ", source, StringComparison.Ordinal);
            Assert.DoesNotContain("static IGH_", source, StringComparison.Ordinal);
        }

        /// <summary>
        /// 5.9：不自动拉起 GH。官方走的是"只取不建"，目标解析层没给出画布就如实失败——
        /// 一个只读查询顺手创建文档，会让"看看现在有什么"产生持久后果。
        /// </summary>
        [Fact]
        public void TheOnlinePathNeverCreatesADocument()
        {
            string source = File.ReadAllText(OperationSource);

            Assert.DoesNotContain("new GH_Document(", source, StringComparison.Ordinal);
            Assert.DoesNotContain("NewDocument(", source, StringComparison.Ordinal);
        }

        /// <summary>
        /// 5.4 的改判必须两条 lane 同时生效。这条钉住在线侧确实收了 standalone param 的入边——
        /// 只改离线一边，块 E 的双源一致性当场破，而那要等真机跑起来才会暴露。
        /// </summary>
        [Fact]
        public void TheOnlinePathAlsoCollectsInboundWiresOfStandaloneParams()
        {
            string source = File.ReadAllText(OperationSource);

            Assert.Contains("if (item is IGH_Param standalone)", source, StringComparison.Ordinal);
        }

        /// <summary>操作组只有注册进目录才受理；漏了这一行，能力在 describe 里根本不出现。</summary>
        [Fact]
        public void TheOperationGroupIsRegisteredIntoTheCatalog()
        {
            string entry = File.ReadAllText(RepoLayout.PathOf(RepoProject.Grasshopper, "Operations", "GhOperations.cs"));

            Assert.Contains("new GhWireGraphOperations()", entry, StringComparison.Ordinal);
        }

    }
}
