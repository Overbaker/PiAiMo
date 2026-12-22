// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMoCore;
using AiMo.Rhino.Pipeline;
using AiMo.Rhino.Preview;
using Rhino;
using System;
using System.Collections.Generic;
using AiMo.Core.Preview;
using AiMo.Core.ScriptInstance;

namespace AiMo.Rhino.Main
{
    /// <summary>
    /// 会话级的脚本宿主(task 8.2):持有**跨 run 复用**的那部分状态 —— 已加载程序集的快照槽、预览器、
    /// 以及最后一次被认领的目标文档 —— 并负责 Rhino 命令回调 <see cref="RunCurrent"/>。
    ///
    /// 为什么要和 <see cref="RhinoExecutor"/> 分开:executor 按 `specs/target-session` 必须**每次执行一个新实例**
    /// (每 run 独立的 RunContext/Executor/报告对象),而命令回调这条路是**跨 run 存在**的 ——
    /// LinkSelect 的交互重跑发生在没有任何 run 在飞的时候,它需要一个稳定的宿主。
    /// 把两者揉在一个类里,就只能二选一:要么 executor 复用(违反规范),要么交互重跑无处安放。
    ///
    /// 线程:<see cref="RunCurrent"/> 与 <see cref="PublishAssembly"/>/<see cref="ClearAssembly"/> 必须都在
    /// **UI 线程**执行。但**同一线程不等于互斥** —— 脚本体的模态拾取(`GetObject`)会泵消息,排队的
    /// `InvokeAndWait` 能重入进来;所以释放被换出的程序集还要看 <see cref="runDepth"/>,见 <see cref="RetireAssembly"/>。
    /// </summary>
    class RhinoScriptHost
    {
        readonly Previewer previewer = new Previewer();
        readonly DisposableSlot<CompiledAssemblyInfo> assemblySlot = new DisposableSlot<CompiledAssemblyInfo>();
        readonly RhinoRunRegistry runRegistry;

        /// <summary>
        /// 最后一次被 skill run 认领的目标文档运行期序号(0 = 尚无)。交互式重跑只许打在它上面 ——
        /// 命令虽是 Hidden 仍可被键入调起,没有这道闸,用户切到别的文档敲一下就能让上一个 AI 脚本在那里重跑。
        /// 只在 UI 线程的 <see cref="RunCurrent"/> 内读写。
        /// </summary>
        uint lastClaimedDocumentSerialNumber;

        public RhinoScriptHost(RhinoRunRegistry runRegistry)
        {
            this.runRegistry = runRegistry ?? throw new ArgumentNullException(nameof(runRegistry));
        }

        /// <summary>
        /// <see cref="RunCurrent"/> 的在栈深度。**UI 线程亲和不足以保证互斥** —— 脚本体的 `GetObject`
        /// 这类模态拾取会泵消息,于是一个排队中的 `InvokeAndWait` 能**重入**到同一个 UI 线程上;
        /// 若此时释放被换出的程序集,就等于抽掉一个 `Main` 还在栈上的脚本实例。
        /// 深度不为 0 时把释放推迟到栈退完(<see cref="pendingDisposal"/>)。
        /// </summary>
        int runDepth;
        readonly List<CompiledAssemblyInfo> pendingDisposal = new List<CompiledAssemblyInfo>();

        public CompiledAssemblyInfo CurrentAssembly => assemblySlot.Current;

        /// <summary>换入新加载的程序集,被换出的旧值择机释放。**必须在 UI 线程调用**。</summary>
        public void PublishAssembly(CompiledAssemblyInfo assembly)
        {
            assembly.ScriptInstance.SetPreviewer(previewer);
            RetireAssembly(assemblySlot.Replace(assembly));
        }

        /// <summary>清空当前程序集并择机释放。**必须在 UI 线程调用**。</summary>
        public void ClearAssembly()
        {
            RetireAssembly(assemblySlot.Replace(null));
        }

        /// <summary>栈上还有 <see cref="RunCurrent"/> 就先记账,等最外层退出时再释放。</summary>
        void RetireAssembly(CompiledAssemblyInfo displaced)
        {
            if (displaced == null)
            {
                return;
            }
            if (runDepth > 0)
            {
                pendingDisposal.Add(displaced);
                return;
            }
            displaced.Dispose();
        }

        void DisposePending()
        {
            foreach (CompiledAssemblyInfo retired in pendingDisposal)
            {
                try
                {
                    retired.Dispose();
                }
                catch
                {
                    // 释放旧程序集失败不该翻掉刚跑完的 run;最坏结果是这一份泄漏到进程结束。
                }
            }
            pendingDisposal.Clear();
        }

        /// <summary>
        /// Rhino 命令回调(经 CSharpScriptCommand → AimoStartExternal),在 UI 线程运行当前已加载脚本的 Main。
        /// 准入由 <see cref="CommandCallbackPolicy"/> 一处判定:只有**被武装且文档相符**的回调才被认领为
        /// 当前 skill run 的执行并恰一次回填结果/异常(task 8.1b);无 run 在飞时只允许在最后一次被认领的
        /// 目标文档上做交互式(LinkSelect)重跑;其余一律拒绝。
        /// </summary>
        public bool RunCurrent(RhinoDoc doc)
        {
            // 全程使用同一个快照:pipe 线程随时可能换入新程序集,中途换手会让 Main 跑在另一份程序集上。
            CompiledAssemblyInfo assembly = assemblySlot.Current;
            if (assembly == null)
            {
                return false;
            }

            RhinoRunSession session = runRegistry.Current;
            uint callbackDocument = doc == null ? 0u : doc.RuntimeSerialNumber;
            // 认领的唯一凭据是「武装窗口 + 文档相符」,恰一次。文档未知(序号 0)时无从相符。
            bool claimedRun = session != null && callbackDocument != 0
                && session.Arming.TryClaim(callbackDocument);

            CommandCallbackAdmission admission = CommandCallbackPolicy.Decide(
                session != null, claimedRun, callbackDocument, lastClaimedDocumentSerialNumber);
            if (admission == CommandCallbackAdmission.Rejected)
            {
                return false;
            }

            bool captureIntoSession = admission == CommandCallbackAdmission.Claimed;
            if (captureIntoSession)
            {
                // 记住本 run 的目标:此后的交互重跑只许打在这个文档上(见 CommandCallbackPolicy 第③条)。
                lastClaimedDocumentSerialNumber = callbackDocument;
            }

            // per-run undo:仅包裹 skill run(UndoPerRun);交互式(LinkSelect)重跑不入 undo 栈。
            RunUndoScope undoScope = null;
            if (captureIntoSession && session.UndoPerRun && doc != null)
            {
                undoScope = RunUndoScope.Begin(new RhinoDocUndoRecorder(doc), session.RunId, $"AiMo Skill Run {session.RunId}");
            }

            // 副作用观测窗口(aimo-continuation-integrity 4.1):在脚本任何代码(OnLoad/BeforeMain/Main)之前开,
            // 在回滚/清理之后关;异常路径同样关。仅对被认领的 skill run —— 交互重跑不产报告。
            // 开窗本身失败不挡执行:报告缺席即「副作用未知」,永不当作「没有副作用」。
            RunEffectWindow effectWindow = null;
            if (captureIntoSession && doc != null)
            {
                try
                {
                    effectWindow = RunEffectWindow.Open(new RhinoDocEffectSource(doc));
                }
                catch
                {
                    effectWindow = null;
                }
            }

            // 清理(目标清除 → OnTargetDocumentChanged(null)、释放被换出的程序集)也在观测窗口内:
            // 它们若改了文档,同样计入;窗口在外层 finally 里关,晚于一切清理。
            try
            {
                runDepth++;
                try
                {
                    CSharpScriptInstance instance = assembly.ScriptInstance;
                    // 命令回调拿到的 doc 就是执行侧解析出的目标;注入后脚本体的 Bake/Select/Preview 全部落在它上面。
                    instance.SetTargetDocument(doc);
                    previewer.SetTargetDocument(doc); // 预览也绑到本 run 的文档,否则会画进用户的其它文档(task 8.1c5)
                    instance.InvokeOnLoadOnce(); // 必须在注入之后:OnLoad 可能 Bake/Redraw
                    previewer.Clear();
                    previewer.EnableDraw();
                    instance.BeforeMain();
                    ScriptReturnValue result = instance.Main();
                    if (captureIntoSession)
                    {
                        session.ResultType = result.GetResultType();
                        session.ResultText = result.GetResultText();
                    }
                    if (previewer.IsEmpty)
                    {
                        previewer.ClosePreview();
                    }
                    undoScope?.Dispose(); // 关闭 undo 记录(整 run 一步可撤销)
                    if (undoScope != null)
                    {
                        effectWindow?.UndoSettled(); // 此后的变更不在这条记录里
                        if (captureIntoSession)
                        {
                            session.Undo = undoScope.ToUndoInfo();
                        }
                    }
                    doc?.Views.Redraw(); // 只重绘本 run 的目标文档;doc 为空即无可重绘,绝不落 ActiveDoc
                    return true;
                }
                catch (Exception ex)
                {
                    if (undoScope != null)
                    {
                        undoScope.Rollback(); // 失败:一步回滚该 run 的几何副作用
                        effectWindow?.UndoSettled(); // 回滚已完成;此后的变更不在这条记录里
                        if (captureIntoSession)
                        {
                            session.Undo = undoScope.ToUndoInfo();
                        }
                    }
                    if (captureIntoSession)
                    {
                        session.Error = $"{Local.Get("RunCommand Exception:")}\r\n   {ex.Message}\r\n{ex.StackTrace} ";
                    }
                    doc?.Views.Redraw(); // 只重绘本 run 的目标文档;doc 为空即无可重绘,绝不落 ActiveDoc
                    return false;
                }
                finally
                {
                    // 最外层退出才真正释放:内层重入(模态拾取泵消息)时释放会抽掉还在栈上的脚本实例。
                    if (--runDepth == 0)
                    {
                        // 目标只在本 run 内有效(task 8.1c3):留着它,Main 之后的事件回调就能对一个陈旧
                        // 甚至已关闭的文档动手,而且落在本 run 的 undo 范围之外。运行中的 Loop 保留其捕获的目标。
                        assembly?.ScriptInstance?.ClearTargetDocumentAfterRun();
                        DisposePending();
                    }
                }
            }
            finally
            {
                if (effectWindow != null)
                {
                    try
                    {
                        // 此刻 undo 记录已定局、清理已结束:RolledBack / UndoRecordComplete 取定局后的值,
                        // 记录关闭之后的写入会让 UndoRecordComplete=false。
                        session.Effects = effectWindow.Close(undoScope);
                    }
                    catch
                    {
                        session.Effects = null; // 关窗失败 = 副作用未知
                    }
                    finally
                    {
                        effectWindow.Dispose();
                    }
                }
            }
        }
    }
}
