// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 唤起 Grasshopper 这条路的源码守卫。
    ///
    /// 本机没有 Rhino,`load_grasshopper` 的**行为**只能在真机验(tasks 4.7)。这里守的是
    /// 那些「一旦写错就悄悄退回旧路、而所有测试照样全绿」的形状:
    ///
    /// 1. `run_command` 的守卫文案不得再推荐 `-`。它推荐了三个月,而 `-` 恰恰是让
    ///    `_Grasshopper` 挂死整个 UI 线程的前缀 —— 一条**反向指导**。
    /// 2. `AiMo.Rhino` 不得引 `Grasshopper.dll`。引了它,插件在没装 GH 的宿主上装载失败,
    ///    而那台机器上本来一条 Rhino 算子都还能用。
    /// 3. 反射取 `LoadEditor` / `AddDocument` 必须**按签名筛重载**。按名字取会挑错一个,
    ///    错误只在 Invoke 时以 `TargetInfoInvocationException` 冒出来,读起来像「这条路不可行」——
    ///    我在真机取证时正是这样误判过一次。
    /// </summary>
    public class GrasshopperActivationGuardTests
    {
        const string ActivationFile = "Operations/GrasshopperActivationOperations.cs";
        const string RunCommandFile = "Operations/AutomationHistoryViewportOperations.cs";

        /// <summary>
        /// 守卫文案不得再推荐 `-`。真机实测:`!_Grasshopper` 可用,而 `-_Grasshopper` /
        /// `!-_Grasshopper` 卡在 `Grasshopper option ( … ):` 上,队列并行度 1 ⇒ 宿主变砖。
        /// </summary>
        [Fact]
        public void RunCommandGuardNoLongerRecommendsTheWedgingPrefix()
        {
            string source = Read(RepoProject.Rhino, RunCommandFile);

            Assert.False(source.Contains("prefix it with '-'", StringComparison.Ordinal),
                "run_command 的守卫又在推荐 '-' 前缀 —— 那正是让 _Grasshopper 挂死 UI 线程的那个");
            Assert.True(source.Contains("load_grasshopper", StringComparison.Ordinal),
                "守卫文案必须指出唤起 GH 该走 load_grasshopper,否则调用方只会换个前缀再试一次");
        }

        /// <summary>
        /// `AiMo.Rhino` 引了 `Grasshopper.dll` 就等于要求宿主装了 GH。全程反射是刻意的,
        /// 不是图省事 —— 这条守卫防的是有人「顺手加个引用把反射改干净」。
        /// </summary>
        [Fact]
        public void ActivationUsesReflectionAndNeverReferencesGrasshopper()
        {
            string source = Read(RepoProject.Rhino, ActivationFile);

            Assert.False(source.Contains("using Grasshopper", StringComparison.Ordinal),
                $"{ActivationFile} 引了 Grasshopper —— 没装 GH 的宿主上 AiMo.Rhino 会装载失败");

            // 工程文件路径从 RepoLayout 取,不写死名字 —— 改名时守卫不该跟着一起红。
            string project = File.ReadAllText(RepoLayout.ProjectFile(RepoProject.Rhino));
            Assert.False(project.Contains("Grasshopper", StringComparison.OrdinalIgnoreCase),
                $"{RepoLayout.ProjectName(RepoProject.Rhino)} 出现了 Grasshopper 引用 —— "
                + "GH 侧的东西属于 .gha,不属于 .rhp");
        }

        /// <summary>
        /// 两处反射都必须按签名筛。`AddDocument` 有三个重载(其一是
        /// `AddDocument(GH_Document, out bool)`),`GetMethod("AddDocument")` 会挑到它并在
        /// Invoke 时抛 `TargetInvocationException`。
        /// </summary>
        [Fact]
        public void ReflectionPicksOverloadsBySignature()
        {
            string source = Read(RepoProject.Rhino, ActivationFile);

            Assert.True(source.Contains("GetMethod(\"LoadEditor\", Type.EmptyTypes)", StringComparison.Ordinal),
                "LoadEditor 必须按空签名取,不能按名字取");
            Assert.False(source.Contains("GetMethod(\"AddDocument\")", StringComparison.Ordinal),
                "AddDocument 按名字取会挑到 out-bool 那个重载,Invoke 时抛 TargetInvocationException");
        }

        /// <summary>
        /// 判据只有一条:**一份画布都没有就补**,不分冷热路径。
        ///
        /// 这条守卫从前钉的是相反的东西 —— 「冷路径不补,GH 自己会建」。
        /// 2026-09-04 windows-test-host 实测推翻:冷启动调用返回 `CanvasCount 0` 之后,隔着数秒再问仍是 0,
        /// GH 8.31 不自建。**那条守卫钉住的是一个信念,不是一个行为** ——
        /// 它全绿了三周,而冷启动后 GhDocument scope 的算子一直在报 TargetDocumentNotFound。
        /// </summary>
        [Fact]
        public void CanvasIsBackfilledWheneverThereIsNone()
        {
            string source = Read(RepoProject.Rhino, ActivationFile);

            Assert.False(source.Contains("if (alreadyLoaded &&", StringComparison.Ordinal),
                "补画布又只在已加载路径做了 —— 冷启动后一份画布都不会有");
            Assert.True(source.Contains("CanvasCount == 0", StringComparison.Ordinal),
                "补画布必须以「一份都没有」为条件");
        }

        /// <summary>
        /// 补进去的画布必须**开解算**。`DocumentServer.AddDocument` 只登记:文档 `Enabled` 保持 false、
        /// 画布也不指向它,于是组件的 `SolveInstance` 永不触发 —— 而 `SolutionEnd` 照常触发,
        /// 代码 lane 因此把一个文档级开关问题报成「组件没参与这次解算」(2026-09-04 windows-test-host 实测)。
        /// 这一条本机验不了行为,只能钉住形状。
        /// </summary>
        [Fact]
        public void BackfilledCanvasIsEnabledForSolving()
        {
            string source = Read(RepoProject.Rhino, ActivationFile);

            Assert.True(source.Contains("ActivateDocument(document)", StringComparison.Ordinal),
                "AddDocument 之后没有 ActivateDocument —— 新画布是死的,组件永不解算");
            Assert.True(source.Contains("GetProperty(\"Enabled\")", StringComparison.Ordinal),
                "ActivateDocument 必须把文档的 Enabled 置 true:那才是解算的开关");
        }

        /// <summary>
        /// **编辑器可见是代码 lane 的硬前提,不是给人看的**。`LoadEditor()` 只把编辑器建出来,
        /// 真机实测 `Visible=False`;而 GH 的解算泵由可见编辑器驱动,不可见时
        /// 文档永不解算 ⇒ `TargetAiMoGHBusy`,越过之后组件脚本也永不完成 ⇒ `ExecutionTimedOut`。
        /// 这条守卫防的是有人把它当成「UI 细节」删掉。
        /// </summary>
        [Fact]
        public void ActivationMakesTheEditorVisible()
        {
            string source = Read(RepoProject.Rhino, ActivationFile);

            Assert.True(source.Contains("EnsureEditorVisible()", StringComparison.Ordinal),
                "load_grasshopper 不再确保编辑器可见 —— GH 会停在「已加载但没有解算泵」的半死状态，"
                + "算子 lane 照常工作而代码 lane 整条不通");
            Assert.True(source.Contains("GetMethod(\"Show\", Type.EmptyTypes)", StringComparison.Ordinal),
                "Show 必须按空签名取:Form 上还有 Show(IWin32Window)");
        }

        /// <summary>新组必须挂进 `Groups()`,否则它注册了却永远不进目录,而没有测试会红。</summary>
        [Fact]
        public void ActivationGroupIsWiredIntoTheCatalog()
        {
            string source = Read(RepoProject.Rhino, "Operations/RhinoOperations.cs");

            Assert.True(source.Contains("new GrasshopperActivationOperations()", StringComparison.Ordinal),
                "GrasshopperActivationOperations 没挂进 RhinoOperations.Groups() —— load_grasshopper 不会出现在目录里");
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
