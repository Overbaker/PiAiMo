// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: Rhino 命令入口，触发 AiMo 脚本启动。
// 评价: 命令职责单一，易于维护。
// 建议: 可增加重复调用保护与状态提示。
using Rhino;
using Rhino.Commands;

namespace AiMo.Rhino.Main
{
    public class AiMoCommand : Command
    {
        AimoStartExternal Aimo { get; }
        public AiMoCommand()
        {
            Instance = this;
            Aimo = new AimoStartExternal();
        }

        ///<summary>The only CurrentScriptInstance of this command.</summary>
        public static AiMoCommand Instance { get; private set; }

        ///<returns>The command name as it appears on the Rhino command plane.</returns>
        public override string EnglishName => "AiMo";

        protected override Result RunCommand(RhinoDoc doc, RunMode mode)
        {

            RhinoApp.WriteLine($"Current AiMo.Rhino.rhp released at {Version.version}");
            Aimo.StartAimoScript();
            return Result.Success;
        }
    }
}


