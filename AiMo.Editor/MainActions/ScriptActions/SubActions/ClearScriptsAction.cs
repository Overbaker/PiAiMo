// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 脚本子动作实现（ClearScriptsAction）
// 评价: 动作粒度清晰
// 建议: 可补充错误提示与回滚处理
using AiMo.Compile.CodeScripts;
using AiMo.Compile.Localization;
using System.Windows;
using AiMo.Editor.CodeScripts;

namespace AiMo.Editor.MainActions.ScriptActions.SubActions
{
    /// <summary>
    /// 关闭窗口时的三态决策：保存、丢弃、取消
    /// </summary>
    public enum CloseDecision { Save, Discard, Cancel }

    /// <summary>
    /// 新开代码窗口，清理代码窗口
    /// </summary>
    class ClearScriptsAction(ActionsController actions, ScriptManager scriptManager)
    {
        readonly ActionsController actions = actions;
        readonly ScriptManager scriptManager = scriptManager;
        public void NewScriptWindow()
        {
            // 实现创建新脚本窗口的逻辑
            if (!Entrance.AiMoProgram.Instance.OpenNewAimoScriptForm("", out string error))
            {
                actions.ClearDebugPrint();
                actions.Printer.PrintDebug(error);
            }
        }
        /// <summary>
        /// 检查未保存状态，返回三态决策：
        ///   Save    — 用户选择保存且保存成功
        ///   Discard — 用户选择不保存/放弃
        ///   Cancel  — 用户取消关闭
        /// </summary>
        public async Task<CloseDecision> CheckNotSaveOrCancel()
        {
            actions.ClearDebugPrint();
            if (!await actions.SyncAction.SyncScriptsWithFormat())
            {
                // 无法同步，格式有误
                MessageBoxResult re = MessageBox.Show(actions.MainWindow,
                    Local.Get("Current script has wrong format, and cannot save. Do you want to continue without save?"),
                    Local.Get("Warning"), MessageBoxButton.YesNo);
                // Yes = 放弃保存继续关闭；No = 取消关闭
                return re == MessageBoxResult.Yes ? CloseDecision.Discard : CloseDecision.Cancel;
            }
            scriptManager.CheckNotSave(actions.MainWindow, out bool cancel, out bool saved, out string printInfo);
            actions.Printer.PrintDebug(printInfo);
            if (cancel)
                return CloseDecision.Cancel;
            return saved ? CloseDecision.Save : CloseDecision.Discard;
        }

        public async void ClearScript()
        {
            var decision = await CheckNotSaveOrCancel();
            if (decision == CloseDecision.Cancel)
            {
                return;
            }
            // 实现清除脚本的逻辑
            scriptManager.ResetToNew();
            // 同步AiMoScript修改到前台
            await actions.SyncAction.BringBackScriptToEditor();
            // Clear Undo Records
            actions.Editor.Document.UndoStack.ClearAll();
        }
    }
}
