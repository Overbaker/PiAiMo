// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 脚本子动作实现（OpenSaveScriptAction）
// 评价: 动作粒度清晰
// 建议: 可补充错误提示与回滚处理
using AiMo.Compile.CodeScripts;
using AiMo.Compile.CodeScripts.IO;
using AiMo.Compile.Localization;
using AiMo.Editor.Windows.SaveCode;
using AiMo.Editor.CodeScripts;
namespace AiMo.Editor.MainActions.ScriptActions.SubActions
{
    class OpenSaveScriptAction(ActionsController actions, ScriptManager scriptManager)
    {
        readonly ActionsController actions = actions;
        readonly ScriptManager scriptManager = scriptManager;
        // Drop 的时候，从这里打开
        public void OpenScriptWithPath(string path)
        {
            if (CodeIO.IsValidAiMoScriptFilePath(path))
            {
                CodeIO.RepairFileExtension(ref path);
                if (!Entrance.AiMoProgram.Instance.OpenNewAimoScriptForm(filePath: path, out string error))
                {
                    actions.ClearDebugPrint();
                    actions.Printer.PrintDebug(error);
                }
            }
        }
        public void OpenScript()
        {
            if (!scriptManager.PerformOpen(out string error))
            {
                actions.ClearDebugPrint();
                actions.Printer.PrintDebug(error);
            }
        }
        public async void SaveScript()
        {
            actions.ClearDebugPrint();
            if (!await actions.SyncAction.SyncScriptsWithFormat())
            {
                // 无法同步，格式有误
                return;
            }
            // 实现保存脚本的逻辑
            if (scriptManager.NotSave)
            {
                ShareSaveResult saveResult = scriptManager.ShowShareSaveInfo(SaveMode.Save);
                if (saveResult.OK)
                {
                    scriptManager.PerformSave(saveResult, out string error);
                    actions.Printer.PrintDebug(error);
                }
            }
            else
            {
                if (scriptManager.HasSavePath) actions.Printer.PrintDebug(Local.Get("Already saved in file:") + Environment.NewLine + scriptManager.SavePath);
                // else save new empty file
            }
        }

        public async void SaveAsScript()
        {
            actions.ClearDebugPrint();
            // 实现另存为脚本的逻辑
            if (!await actions.SyncAction.SyncScriptsWithFormat()) return;
            ShareSaveResult saveResult = scriptManager.ShowShareSaveInfo(SaveMode.SaveAs);
            if (saveResult.OK)
            {
                scriptManager.PerformSave(saveResult, out string error);
                actions.Printer.PrintDebug(error);
            }
        }
    }
}
