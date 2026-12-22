// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 编辑器「运行」动作:同步 → 预检 → 编译 → 经宿主会话执行,返回 v2 终态报告。
using AiMo.Common.Execution;
using AiMo.Compile.CodeScripts;
using Microsoft.CodeAnalysis.Text;
using AiMo.Editor.CodeScripts;

namespace AiMo.Editor.MainActions.ScriptActions.SubActions
{
    class ExecuteCodeAction(ActionsController actions, ScriptManager scriptManager)
    {
        readonly ActionsController actions = actions;
        readonly ScriptManager scriptManager = scriptManager;

        public async Task ExecuteCode()
        {
            await ExecuteCodeWithReport();
        }

        public async Task<ExecutionReport> ExecuteCodeWithReport()
        {
            actions.ClearDebugPrint();
            if (!await actions.SyncAction.SyncScriptsWithFormat())
            {
                return Failure(SkillErrorCodes.InvalidRequest, "SyncScriptsWithFormat failed");
            }

            SourceText sourceText = await actions.CurrentSourceText();
            if (scriptManager.CompileMode != AiMo.Compile.Mode.ScriptComplileMode.ExternalAssemblies
                && !AiMo.Compile.Utils.PreCheck(sourceText.Lines.Select(x => x.ToString()), out string precheckError))
            {
                actions.Printer.PrintDebug(precheckError);
                return Failure(SkillErrorCodes.CompileFailed, precheckError);
            }

            ScriptManager.CompileOutcome compiled = await scriptManager.CompileAsync();
            if (!compiled.Succeeded)
            {
                actions.Printer.PrintDebug(compiled.Error);
                bool ghInRhino = scriptManager.CompileMode == AiMo.Compile.Mode.ScriptComplileMode.RhinoScript
                    && GhLaneDiagnostic.IsMissingGhTypeInDiagnostics(compiled.Error);
                ExecutionReport failed = Failure(ghInRhino ? GhLaneDiagnostic.Code : SkillErrorCodes.CompileFailed,
                    ghInRhino ? GhLaneDiagnostic.Message + " " + compiled.Error : compiled.Error);
                failed.CompileDiagnostics = compiled.Error.Split(
                    new[] { Environment.NewLine }, StringSplitOptions.RemoveEmptyEntries);
                return failed;
            }

            if (compiled.CompileTime.Length > 0) actions.Printer.PrintDebug(compiled.CompileTime);
            ExecutionReport report = await scriptManager.ExecuteAsync(actions.Printer);
            report.CompileSucceeded = true;
            return report;
        }

        static ExecutionReport Failure(string code, string detail)
        {
            return ExecutionReport.Fault(Guid.NewGuid(), ExecutionStatus.Failed, code, detail ?? "");
        }
    }
}
