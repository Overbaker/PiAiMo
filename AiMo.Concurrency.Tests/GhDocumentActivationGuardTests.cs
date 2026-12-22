// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Text.RegularExpressions;
using AiMo.TestSupport;
using Xunit;

namespace AiMo.Concurrency.Tests
{
    /// <summary>
    /// 「解算之前先开解算」守卫。
    ///
    /// <c>DocumentServer.AddDocument</c> 只登记,不开解算:文档的 <c>Enabled</c> 保持 false。
    /// 这样的文档上组件的 <c>SolveInstance</c> 永不触发,而 <c>SolutionEnd</c> **照常触发** ——
    /// 代码 lane 于是把一个文档级开关问题报成「组件没参与这次解算」;`gh_run_solution` 那边则更糟,
    /// <c>NewSolution</c> 静默 no-op,操作回报「成功」而一个组件都没跑。
    /// 2026-09-04 windows-test-host 实测:组件在画布上、自身 Enabled 为 true、端口已建、
    /// SolverState 从 NeverSolved 变成 Idle,唯一的直接证据只有输出 <c>DataCount == 0</c>。
    ///
    /// 本机没有 Grasshopper,这件事的**行为**验不了,只能钉住形状。
    /// **这些是文本守卫,能力有限**:它们证明「那行代码在」,证不了「它在所有路径上都被执行到」。
    /// 真正的判据在真机(tasks 5.2)。
    /// </summary>
    public class GhDocumentActivationGuardTests
    {
        /// <summary>
        /// 代码 lane 的解算入口。这里漏掉 = 用户拿到「组件没参与这次解算」而组件好端端在画布上。
        /// </summary>
        [Fact]
        public void TheCodeLaneEnablesTheDocumentBeforeSchedulingASolution()
        {
            string source = File.ReadAllText(
                RepoLayout.PathOf(RepoProject.Grasshopper, "Connector", "ScriptRunner.cs"));

            int enables = source.IndexOf("EnableForSolving(document)", StringComparison.Ordinal);
            // P0 owns the actual synchronous solve with a work ticket; a skipped ScheduleSolution
            // callback would still let GH start its independently scheduled solution.
            int schedules = source.IndexOf("document.NewSolution(", StringComparison.Ordinal);

            Assert.True(enables >= 0, "代码 lane 排解算前不再开解算 —— 文档是死的,组件永不 SolveInstance");
            Assert.True(schedules >= 0, "实际 NewSolution 入口不见了，请重定位而不是删除启用顺序守卫");
            Assert.True(enables < schedules, "开解算必须在排解算之前");
        }

        /// <summary>
        /// 显式的「跑它」动词。文档没开解算时 <c>NewSolution</c> 是静默 no-op —— 那是最坏的一种失败。
        /// </summary>
        [Fact]
        public void RunSolutionEnablesTheDocumentBeforeSolving()
        {
            string source = File.ReadAllText(
                RepoLayout.PathOf(RepoProject.Grasshopper, "Operations", "GhParameterSolutionOperations.cs"));

            int enables = source.IndexOf("EnableForSolving(context.Document)", StringComparison.Ordinal);
            // host-integration 9.1 (f90a9a46): omitted nullable ExpireAll means false.
            int solves = source.IndexOf("NewSolution(parameters.ExpireAll == true)", StringComparison.Ordinal);

            Assert.True(enables >= 0, "gh_run_solution 不再开解算 —— NewSolution 会静默 no-op 并回报成功");
            Assert.True(solves >= 0, "实际 NewSolution 入口不见了，请重定位而不是删除启用顺序守卫");
            Assert.True(enables < solves, "开解算必须在 NewSolution 之前");
        }

        /// <summary>我们自己建的空文档要当场变活:调用方拿到 id 之后直接就能用。</summary>
        [Fact]
        public void CreatingADocumentActivatesIt()
        {
            string source = File.ReadAllText(
                RepoLayout.PathOf(RepoProject.Grasshopper, "Operations", "GhHostDocumentOperations.cs"));

            Assert.Contains("GhDocumentActivation.ActivateNewDocument(document)", source);
        }

        /// <summary>
        /// **打开不等于运行。** 挂画布会让 GH 同步跑一次 NewSolution,开解算则让它能被别处触发 ——
        /// 对一份刚从磁盘打开、里面可能有会写 Rhino 文档的组件的用户定义,两样都不该由 open 代做。
        /// </summary>
        [Fact]
        public void OpeningAUserDefinitionLeavesItInert()
        {
            // 剥注释后扫:注释里必须能点名它们(说明「为什么这里刻意不调」正需要点名),代码里不行。
            string source = StripComments(File.ReadAllText(
                RepoLayout.PathOf(RepoProject.Grasshopper, "Operations", "GhDocumentLifecycleOperations.cs")));

            Assert.DoesNotContain("GhDocumentActivation.ActivateNewDocument", source);
            Assert.DoesNotContain("GhDocumentActivation.EnableForSolving", source);
        }

        static string StripComments(string text) =>
            Regex.Replace(text, @"//[^\n]*|/\*.*?\*/", "", RegexOptions.Singleline);

        /// <summary>
        /// 接管画布与开解算的顺序是死的:<c>GH_Canvas.Document</c> 的 setter 会动新旧两份文档的 Enabled,
        /// 反过来会把刚设好的值盖掉。且只接管**空**画布 —— 抢别人正在看的画布等于改用户的东西。
        /// </summary>
        [Fact]
        public void ActivationTakesOnlyAnEmptyCanvasAndDoesItFirst()
        {
            string source = File.ReadAllText(
                RepoLayout.PathOf(RepoProject.Grasshopper, "Operations", "GhDocumentActivation.cs"));

            int takesCanvas = source.IndexOf("canvas.Document = document", StringComparison.Ordinal);
            int enables = source.IndexOf("EnableForSolving(document)", StringComparison.Ordinal);

            Assert.True(takesCanvas >= 0, "不再接管空画布 —— 编辑器会显示不出这份文档");
            Assert.True(enables >= 0, "ActivateNewDocument 不再开解算");
            Assert.True(takesCanvas < enables,
                "顺序反了:GH_Canvas.Document 的 setter 会动 Enabled,接管必须在开解算之前");
            Assert.Contains("canvas.Document == null", source);
        }
    }
}
