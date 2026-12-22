// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Runtime.CompilerServices;
using Rhino;

// 目标文档的注入面对**宿主**开放、对**用户脚本**关闭。
// 用户脚本继承 CSharpScriptInstance / GHCSharpScriptInstance，若能自己调 SetTargetDocument，
// 就能在 run 中途把自己改指到别的文档上 —— 那正是这套不变量要挡的事。
// 🔴 这两行钉的是**程序集名**，不是工程名。M5 改程序集名时必须同步 ——
// 漏了的症状是「SetTargetDocument is inaccessible」，错因指向可见性而不是指向改名。
[assembly: InternalsVisibleTo("AiMo.Rhino")]
[assembly: InternalsVisibleTo("AiMo.Grasshopper")]

namespace AiMo.Core.ScriptInstance
{
    /// <summary>
    /// 两个宿主脚本基类的共同父类。
    ///
    /// **只装两样东西**：目标文档三件套，以及只依赖它的 Bake。判据是「逐字重复」或「背负不变量」——
    /// 两者都不满足的就留在宿主。`Print` 因此不在这里（两侧实现不同：Rhino 自己格式化后交
    /// <c>IDebugPrinter</c>，GH 委托 <c>PrinterManager</c>），入口方法（<c>Main</c> / <c>SolveInstance</c>）
    /// 更是各自的执行模型，不该统一。
    ///
    /// 目标文档这一组值得单一实现的理由不是"少写二十行"，是它**背着一条不变量**：
    /// 绝不回落 <c>RhinoDoc.ActiveDoc</c>，未注入即抛。先前它由两份实现各自维持，
    /// 于是"两份会不会漂开"要靠源码扫描守卫盯着；收成一份之后，它只有一个地方能被破坏。
    /// </summary>
    public abstract partial class ScriptInstanceBase
    {
        RhinoDoc targetDocument;

        /// <summary>本次执行的目标文档，由宿主在脚本体运行**之前**注入。</summary>
        internal void SetTargetDocument(RhinoDoc document)
        {
            targetDocument = document;
            OnTargetDocumentChanged(document);
        }

        /// <summary>
        /// 脚本体一切几何/视图操作**必须**经此取文档，不得直接读 <c>RhinoDoc.ActiveDoc</c>：
        /// 用户在执行期间切换活动文档时，直读会写到别的文档上，且那些改动不在本 run 的 undo 记录里（逃出回滚）。
        /// 未注入即抛 —— 宁可整条 run 明确失败，也不静默落到"当时恰好活动"的文档。
        /// </summary>
        protected RhinoDoc TargetDoc =>
            targetDocument ?? throw new InvalidOperationException(
                "AiMo script target document is not set; the run must resolve an explicit target before executing.");

        /// <summary>
        /// run 结束时清除目标。留着它意味着脚本体之后的事件回调/异步续体仍能拿到一个
        /// **陈旧甚至已关闭**的文档，而且那些改动落在本 run 的 undo 范围之外。
        /// </summary>
        internal void ClearTargetDocumentAfterRun()
        {
            targetDocument = null;
            OnTargetDocumentChanged(null);
        }

        /// <summary>
        /// 目标变更的宿主钩子。Rhino 侧用它把同一目标同步给 Link/Select 系列 helper ——
        /// 那些 helper 也是脚本侧 API，必须与 <see cref="TargetDoc"/> 落在同一个文档上。
        /// </summary>
        protected virtual void OnTargetDocumentChanged(RhinoDoc document)
        {
        }
    }
}
