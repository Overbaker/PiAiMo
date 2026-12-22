// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 脚本分析/语法处理（SyntaxConverter）
// 评价: 解析职责明确
// 建议: 可补充边界条件与错误提示
using AiMo.Compile.GHAiMo;
using AiMo.Compile.Localization;
using AiMo.Compile.Mode;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Microsoft.CodeAnalysis.Text;

namespace AiMo.Compile.CodeScripts.Analysis
{
    public static class SyntaxConverter
    {
        /// <summary>
        /// "Main"
        /// </summary>
        public const string MainMethodName_RhinoScript = "Main";
        /// <summary>
        /// "SolveInstance"
        /// </summary>
        public const string MainMethodName_GrasshopperScript = "SolveInstance";
        /// <summary>
        /// "CSharpScriptInstance"
        /// </summary>
        public const string Script_InstanceName_RhinoScript = "CSharpScriptInstance";
        /// <summary>
        /// "GHCSharpScriptInstance"
        /// </summary>
        public const string Script_InstanceName_GrasshopperScript = "GHCSharpScriptInstance";

        /// <summary>
        /// <paramref name="langInCN"/> 决定诊断的语言。它由**调用方**给出而非读进程全局标志 ——
        /// 常驻进程里两个并发请求可以各选各的语言,而全局标志只有一个。
        /// </summary>
        public static SyntaxConvertResult ConvertDocumentToAiMoScriptSource(SyntaxNode? rootnode, bool langInCN)
        {
            SyntaxConvertResult result = new SyntaxConvertResult { LangInCN = langInCN };

            if (rootnode is CompilationUnitSyntax compilation)
            {
                SourceText sourceText = compilation.GetText();

                if (!AnalysisRootMember(compilation, sourceText, result))
                {
                    return result;
                }
                UsingFix.PerformFix(compilation, result);
                result.ReferenceDirectives = FixReferenceDirectives(compilation, result.LangInCN, out string printInfo);
                result.PrintInformation += printInfo;
            }
            else
            {
                result.PrintInformation = "Cannot Get CompilationUnitSyntax in SyntaxNode when convert document to AiMo Script Source";
                return result;
            }

            if (result.CompileMode == ScriptComplileMode.GrasshopperScript)
            {
                result.GH_ParameterInfo = GH_SyntaxAnalyzer.FindMethodCalls(rootnode, result.LangInCN, out string printInfo, out bool canSendToGH);
                result.PrintInformation += printInfo;
                if (!canSendToGH) return result;
            }

            result.Result = true;
            return result;
        }

        static string[] FixReferenceDirectives(CompilationUnitSyntax compilation, bool langInCN, out string printInfo)
        {
            List<string> references = new List<string>();
            printInfo = "";
            foreach (var directive in compilation.GetReferenceDirectives())
            {
                string filePath = directive.File.ValueText;
                if (!System.IO.Path.IsPathFullyQualified(filePath))
                {
                    printInfo += string.Format(Local.Get("Reference file (#r {0}) is not fully file path.", langInCN), filePath);
                }
                else if (!System.IO.File.Exists(filePath))
                {
                    printInfo += string.Format(Local.Get("Reference file (#r {0}) is not existed.", langInCN), filePath);
                }
                references.Add(filePath);
            }
            return references.ToArray();
        }

        static bool AnalysisRootMember(CompilationUnitSyntax compilation, SourceText sourceText, SyntaxConvertResult result)
        {
            result.CompileMode = ScriptComplileMode.ExternalAssemblies;

            foreach (MemberDeclarationSyntax member in compilation.Members)
            {
                if (member is FileScopedNamespaceDeclarationSyntax namespaceDeclarationSyntax)
                {
                    result.HasNameSpace = true;
                    result.Classes.Add($"namespace {namespaceDeclarationSyntax.Name};");
                    foreach (MemberDeclarationSyntax subMember in namespaceDeclarationSyntax.Members)
                    {
                        if (!DealWithFirstLevelClass(subMember, sourceText, result)) return false;
                    }
                }
                else if (member is NamespaceDeclarationSyntax namespaceSyntax)
                {
                    result.HasNameSpace = true;
                    result.Classes.Add($"namespace {namespaceSyntax.Name};");
                    foreach (MemberDeclarationSyntax subMember in namespaceSyntax.Members)
                    {
                        if (!DealWithFirstLevelClass(subMember, sourceText, result)) return false;
                    }
                }
                else
                {
                    if (!DealWithFirstLevelClass(member, sourceText, result)) return false;
                }
            }

            if (result.CompileMode != ScriptComplileMode.ExternalAssemblies && result.HasNameSpace)
            {
                result.PrintInformation = result.CompileMode == ScriptComplileMode.RhinoScript ?
                    Local.Get("Cannot set namespace when compile code for AiMo Rhino", result.LangInCN) :
                    Local.Get("Cannot set namespace when compile code for AiMo Grasshopper", result.LangInCN);
                return false;
            }

            if (result.CompileMode == ScriptComplileMode.ExternalAssemblies && !result.HasNameSpace)
            {
                Local.Get("Warning! It is recommended to set a namespace when compiling code from external assemblies.", result.LangInCN);
            }

            return true;
        }

        static bool DealWithFirstLevelClass(MemberDeclarationSyntax member, SourceText sourceText, SyntaxConvertResult result)
        {
            MainClassType mainClassType = IsMainClass(member, out ClassDeclarationSyntax? classDeclaration);

            if (mainClassType == MainClassType.None || classDeclaration == null)
            {
                result.Classes.AddLinesFromSourceText(member.FullSpan, sourceText);
                if (member.Modifiers.Any(x => x.IsKind(Microsoft.CodeAnalysis.CSharp.SyntaxKind.PublicKeyword)))
                {
                    result.HasPublicCustomizedClasses = true;
                }
            }
            else
            {
                int mainMethodCount = 0;
                MainMethodType mainMethodType = MainMethodType.None;
                foreach (MemberDeclarationSyntax mainClassMember in classDeclaration.Members)
                {
                    mainMethodType = mainClassMember.IsMainMethod(out TextSpan methodBodySpan);
                    if (mainMethodType != MainMethodType.None)
                    {
                        mainMethodCount++;

                        result.Mains.AddLinesFromSourceText(methodBodySpan, sourceText);

                        TextSpan beforeMainContent = TextSpan.FromBounds(
                            classDeclaration.OpenBraceToken.Span.End,
                            mainClassMember.FullSpan.Start);
                        result.Functions.AddLinesFromSourceText(beforeMainContent, sourceText);

                        TextSpan afterMainContent = TextSpan.FromBounds(
                            mainClassMember.FullSpan.End,
                            classDeclaration.CloseBraceToken.Span.Start);
                        result.Functions.AddLinesFromSourceText(afterMainContent, sourceText);
                        break;
                    }
                }

                if (mainMethodCount != 1)
                {
                    result.PrintInformation = result.CompileMode == ScriptComplileMode.RhinoScript ?
                        Local.Get("Must contains only one Main() method in the CSharpScriptInstance class", result.LangInCN) :
                        Local.Get("Must contains only one SolveInstance() method in the GHCSharpScriptInstance class", result.LangInCN);
                    return false;
                }

                if ((int)mainClassType != (int)mainMethodType)
                {
                    result.PrintInformation = mainClassType == MainClassType.RhinoInstance ?
                        Local.Get("Must contains only one Main() method in the CSharpScriptInstance class", result.LangInCN) :
                        Local.Get("Must contains only one SolveInstance() method in the GHCSharpScriptInstance class", result.LangInCN);
                    return false;
                }

                result.CompileMode = mainMethodType == MainMethodType.Main ? ScriptComplileMode.RhinoScript : ScriptComplileMode.GrasshopperScript;
                return true;
            }

            return true;
        }

        static MainMethodType IsMainMethod(this MemberDeclarationSyntax member, out TextSpan methodBodySpan)
        {
            MainMethodType mainMethodName = MainMethodType.None;
            if (member is MethodDeclarationSyntax methodDeclaration)
            {
                string name = methodDeclaration.Identifier.Text;
                if (name == MainMethodName_RhinoScript || name == MainMethodName_GrasshopperScript)
                {
                    BlockSyntax? body = methodDeclaration.Body;
                    if (body != null)
                    {
                        methodBodySpan = TextSpan.FromBounds(body.OpenBraceToken.Span.End, body.CloseBraceToken.Span.Start);
                        mainMethodName = name == MainMethodName_RhinoScript ? MainMethodType.Main : MainMethodType.SolveInstance;
                        return mainMethodName;
                    }
                }
            }
            methodBodySpan = member.Span;
            return mainMethodName;
        }

        static MainClassType IsMainClass(MemberDeclarationSyntax member, out ClassDeclarationSyntax? classDeclarationResult)
        {
            if (member is ClassDeclarationSyntax classDeclaration)
            {
                classDeclarationResult = classDeclaration;
                string? mainClassName = classDeclaration.BaseList?.Types.FirstOrDefault()?.Type.ToString();
                if (mainClassName == Script_InstanceName_GrasshopperScript)
                {
                    return MainClassType.GrasshopperInstance;
                }
                if (mainClassName == Script_InstanceName_RhinoScript)
                {
                    return MainClassType.RhinoInstance;
                }
            }
            classDeclarationResult = default;
            return MainClassType.None;
        }

        static void AddLinesFromSourceText(this List<string> strings, TextSpan textSpan, SourceText sourceText)
        {
            if (textSpan.End > textSpan.Start)
            {
                SourceText subText = sourceText.GetSubText(textSpan);
                var lines = subText.Lines.Select(x => x.ToString())
                    .SkipWhile(x => string.IsNullOrWhiteSpace(x))
                    .Reverse()
                    .SkipWhile(x => string.IsNullOrWhiteSpace(x))
                    .Reverse();
                strings.AddRange(lines);
            }
        }

        public enum MainClassType
        {
            None = 0,
            RhinoInstance = 1,
            GrasshopperInstance = 2,
        }

        public enum MainMethodType
        {
            None = 0,
            Main = 1,
            SolveInstance = 2,
        }
    }
}
