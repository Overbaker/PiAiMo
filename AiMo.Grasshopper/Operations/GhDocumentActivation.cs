// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using Grasshopper;
using Grasshopper.GUI.Canvas;
using Grasshopper.Kernel;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>
    /// GH 文档的「能不能解算」这件事。
    ///
    /// <c>DocumentServer.AddDocument</c> 只登记,不开解算:文档的 <see cref="GH_Document.Enabled"/>
    /// 保持 false,画布也不指向它。这样的文档上组件的 <c>SolveInstance</c> 永不触发,
    /// 而 <c>SolutionEnd</c> **照常触发** —— 于是代码 lane 把一个文档级开关问题报成
    /// 「组件没参与这次解算」(`ScriptRunner` 的安全网),排查方向整个跑偏。
    /// 2026-09-04 windows-test-host 实测:组件在画布上、自身 Enabled 为 true、端口已建、SolverState
    /// 从 NeverSolved 变成 Idle,唯一的直接证据只有输出 <c>DataCount == 0</c>。
    /// 反射把 Enabled 置 true 后,同一个组件、同一段脚本立刻成功。
    ///
    /// 旧路径撞不上:已删的 <c>DocumentControllerBootstrapper</c> 用
    /// <c>GH_DocumentEditor.ScriptAccess_NewDocument()</c> 建文档,经编辑器建的文档会成为画布文档、
    /// <c>Enabled</c> 因此为 true。那条保证没人写下来,删 bootstrapper 时一起没了。
    /// </summary>
    static class GhDocumentActivation
    {
        /// <summary>
        /// 开解算。**只是允许解算,不排任何解算** —— 所以在「马上就要解算这份文档」的地方调它是安全的,
        /// 而在「刚打开一份用户的 .gh」那种地方不该调:那份定义里可能有会写文档的组件,
        /// 打开不等于运行。
        /// </summary>
        internal static void EnableForSolving(GH_Document document)
        {
            if (document != null)
            {
                document.Enabled = true;
            }
        }

        /// <summary>
        /// 给**我们自己刚建出来的空文档**用:画布空着就接管它,然后开解算。
        ///
        /// 挂画布不是显示细节 —— <c>GH_Canvas.Document</c> 的 setter 会给新文档开解算并**同步跑一次
        /// <c>NewSolution</c></c>。对一份零对象的新文档那没有代价;对一份用户的定义那是一次没人要过的执行,
        /// 所以这条路只走空文档。
        ///
        /// 顺序是死的:先接管,再开解算 —— setter 会动新旧两份文档的 Enabled,反过来会把刚设好的值盖掉。
        /// **只在画布空着时接管**:画布上已有别人的文档时抢过来会把那份禁掉,那是在改用户正在看的东西。
        /// 不在画布上的文档照样能解算(真机实测:第二份不在画布上的文档,代码 lane 照样跑通)——
        /// Enabled 才是解算的开关,挂画布只决定编辑器显示哪一份。
        /// </summary>
        internal static void ActivateNewDocument(GH_Document document)
        {
            if (document == null)
            {
                return;
            }

            GH_Canvas canvas = Instances.ActiveCanvas;
            if (canvas != null && canvas.Document == null)
            {
                canvas.Document = document;
            }

            EnableForSolving(document);
        }

        /// <summary>
        /// 改图算子(加 / 改 / 删组件、连线、赋值、布局)改完之后的**唯一**重算入口:先开解算,再同步 <c>NewSolution</c>。
        ///
        /// host-integration 5.1(← battery 2.9):以前这 12 处各自直接调 <c>NewSolution</c>,而画布打开、
        /// 从未开过解算的 GH 文档上 <c>NewSolution</c> 是静默 no-op —— 改图「成功」而下游一个都没重算。
        /// 收在这里而不是在咽喉点统一开:咽喉点也承载 <c>gh_open_document</c>,而打开不等于运行(battery 2.8)。
        /// 调这里就意味着「这次调用本来就要解算」,开解算因此不改变语义。
        /// 名字刻意含 <c>NewSolution(</c>:`OperationRegistrationInvariantTests` 以此文本认定改图算子组「会解算」。
        /// </summary>
        internal static void EnableThenNewSolution(GH_Document document)
        {
            if (document == null)
            {
                return;
            }

            EnableForSolving(document);
            document.NewSolution(expireAllObjects: false);
        }
    }
}
