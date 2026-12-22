// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 脚本子动作实现（MainWindowButtonActions）
// 评价: 动作粒度清晰
// 建议: 可补充错误提示与回滚处理
using AiMo.Common.Paths;
using System.IO;

namespace AiMo.Editor.MainActions.ScriptActions.SubActions
{
    class MainButtonAction(ActionsController owner)
    {
        readonly ActionsController owner = owner;
        bool m_OnRunningScript = false;
        public async void RunButton_Click()
        {
            if (m_OnRunningScript) return;
            m_OnRunningScript = true;
            owner.ClearDebugPrint();
            await owner.ExecuteAction.ExecuteCode();
            m_OnRunningScript = false;
        }
        public void ShowAiMoFolder()
        {
            // 实现显示AiMo文件夹的逻辑
            try
            {
                string path = PathManager.MainFolder;
                if (!Directory.Exists(path))
                {
                    Directory.CreateDirectory(path);
                }
                ActionsUtils.OpenPath(path);
            }
            catch (Exception ex)
            {
                owner.Printer.PrintDebug("Cannot Open AiMo Folder: " + ex.FormatException());
            }
        }
    }
}
