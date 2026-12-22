// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Naming;
using AiMo.Compile.CodeScripts;
using AiMo.Compile.CodeScripts.Analysis;
using AiMo.Compile.Mode;
using Microsoft.CodeAnalysis.CSharp;

namespace AiMo.Compile.Scripts
{
    /// <summary>源码 → 分段脚本源。语法不合法即抛,调用方据此在**接触任何管道之前**以 CompileFailed 终止。</summary>
    public static class SkillCodeParser
    {
        public static ScriptSource Parse(
            string fullCode,
            ScriptComplileMode expectedCompileMode,
            string author,
            string description,
            string question,
            bool langInCN)
        {
            if (string.IsNullOrWhiteSpace(fullCode))
            {
                throw new InvalidDataException("Skill request code is empty.");
            }

            SyntaxConvertResult result = SyntaxConverter.ConvertDocumentToAiMoScriptSource(
                CSharpSyntaxTree.ParseText(fullCode).GetRoot(), langInCN);
            if (!result.Result)
            {
                throw new InvalidDataException(result.PrintInformation);
            }
            if (result.CompileMode != expectedCompileMode)
            {
                throw new InvalidDataException($"Skill request must compile as {expectedCompileMode}.");
            }

            ScriptSource source = new ScriptSource(expectedCompileMode, null, true, langInCN: langInCN);
            source.SetUsingCode(result.Usings);
            source.MainCode.UpdateLines(result.Mains);
            source.AdditionalFunctionCode.UpdateLines(result.Functions);
            source.AdditionalClassCode.UpdateLines(result.Classes);
            source.SetReferenceFiles(result.ReferenceDirectives);
            source.GH_ParamsInfos = result.GH_ParameterInfo;
            source.UpdateScriptMode(result.CompileMode, out _);
            source.Attributes.Author = author;
            source.Attributes.Description = description;
            source.Attributes.InitSourceFromAI(author, question);
            source.HasPublicCustomizedClasses = result.HasPublicCustomizedClasses;
            if (expectedCompileMode == ScriptComplileMode.GrasshopperScript)
            {
                source.DisplayLabel = ComponentDisplayLabelHelper.NormalizeDisplayLabel(description, "AiMoGH");
            }
            return source;
        }
    }
}
