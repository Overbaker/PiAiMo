// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 脚本子动作实现（AppendAdditionCodeAction）
// 评价: 动作粒度清晰
// 建议: 可补充错误提示与回滚处理
using AiMo.Compile.CodeScripts;
using AiMo.Editor.CodeScripts;
namespace AiMo.Editor.MainActions.ScriptActions.SubActions
{
    /// <summary>
    /// 手动添加Code的逻辑在这类组织
    /// </summary>
    class AppendAdditionCodeAction(ActionsController actions, ScriptManager scriptManager)
    {
        readonly ActionsController actions = actions;
        readonly ScriptManager scriptManager = scriptManager;
        public async void AddOnLoad()
        {
            if (scriptManager.CompileMode != AiMo.Compile.Mode.ScriptComplileMode.RhinoScript) return;
            // 先同步到后台
            bool re = await actions.SyncAction.SendEditorScriptToBack();
            if (re)
            {
                // 后台添加加载时执行
                scriptManager.AppendOnLoadCode();
                // 同步AiMoScript修改到前台
                await actions.SyncAction.BringBackScriptToEditor();
            }
        }
    }
}
