// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: Rhino 隐藏命令，供内部触发脚本执行。
// 评价: 命令入口简洁，便于复用。
// 建议: 可增加日志输出以便排查执行失败原因。
using Rhino;
using Rhino.Commands;

namespace AiMo.Rhino.Main
{

    [CommandStyle(Style.Hidden | Style.DoNotRepeat)]
    public class CSharpScriptCommand : Command
    {
        public CSharpScriptCommand()
        {
            Instance = this;
        }
        public static CSharpScriptCommand Instance { get; private set; }

        public override string EnglishName => "CSharpScriptCommand";

        protected override Result RunCommand(RhinoDoc doc, RunMode mode)
        {
            return AimoStartExternal.RunCommand(doc) ? Result.Success : Result.Failure;
        }
    }
}


