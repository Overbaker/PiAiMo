// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 脚本结构与管理（ScriptSource）
// 评价: 结构清晰
// 建议: 可增加缓存与校验
using AiMo.Common.Grasshopper;
using AiMo.Compile.CodeScripts.Init;
using AiMo.Compile.CodeScripts.Analysis;
using AiMo.Compile;
using AiMo.Compile.GHAiMo;
using AiMo.Compile.Localization;
using AiMo.Compile.Mode;
using System.IO;
using System.Text;

namespace AiMo.Compile.CodeScripts
{
    public class ScriptSource : ICompilerScript
    {
        readonly UsingCodeController m_UsingCode = new UsingCodeController();
        readonly ReadonlyCodeBlocks m_ReadonlyCodes = new ReadonlyCodeBlocks();

        public CodeBlock MainCode { get; } = CodeBlock.Default;
        public CodeBlock AdditionalFunctionCode { get; } = CodeBlock.Default;
        public CodeBlock AdditionalClassCode { get; } = CodeBlock.Default;
        public ScriptAttributes Attributes { get; set; } = new ScriptAttributes();

        public string[] ReferenceFiles { get; private set; } = Array.Empty<string>();
        public string DisplayLabel { get; set; } = "";
        public bool IsEmpty_Main => MainCode.IsEmpty;
        public bool IsEmpty => MainCode.IsEmpty && AdditionalClassCode.IsEmpty && AdditionalFunctionCode.IsEmpty;
        public ScriptComplileMode ScriptsMode { get; private set; }

        readonly bool? explicitLangInCN;

        /// <summary>
        /// 生成只读模板块时用的语言。
        ///
        /// **给定了就用给定的**——Router 必须走这条:常驻进程里两个并发请求无法各选各的语言,
        /// 而全局标志一旦被 UI 切换还会影响另一次编译。
        /// **没给定则实时跟随进程语言**——编辑器走这条,它切语言时打开着的脚本需要跟着变,
        /// 这是切换前就有的行为,不能因为这次改造而丢掉。
        /// </summary>
        public bool LangInCN => explicitLangInCN ?? Local.RunningInChinese;

        CodeBlock[] AllCodeBlocks
        {
            get
            {
                m_ReadonlyCodes.GetCurrentCodeBlocks(ScriptsMode, LangInCN, out CodeBlock beforeMain, out CodeBlock beforeFunc, out CodeBlock beforeClass);
                switch (ScriptsMode)
                {
                    case ScriptComplileMode.ExternalAssemblies:
                        return new CodeBlock[]
                        {
                            m_UsingCode.CurrentUsingCode(ScriptsMode),
                            AdditionalClassCode,
                        };
                    default:
                    case ScriptComplileMode.GrasshopperScript:
                    case ScriptComplileMode.RhinoScript:
                        return new CodeBlock[]
                        {
                            m_UsingCode.CurrentUsingCode(ScriptsMode),
                            beforeMain,
                            MainCode,
                            beforeFunc,
                            AdditionalFunctionCode,
                            beforeClass,
                            AdditionalClassCode,
                        };
                }
            }
        }

        /// <summary>
        /// <paramref name="ghPassedFilePath"/> 是 GH 组件带过来的脚本包路径(仅编辑器场景非空)。
        /// 从前这里读 <c>AiMoProgram.Instance</c> 这个 WPF 全局 —— 那让脚本源模型反向依赖前端,
        /// 无窗口 CLI 因此根本无法复用它。改为显式入参。
        ///
        /// 「打开哪份脚本」的判定已搬到 <see cref="GhEditorStartup"/>:它是纯函数、有测试钉住。
        /// 本重载保留只是因为多数调用方要的就是"给我一份空的/示例的"——它们不需要认识 plan。
        /// </summary>
        public ScriptSource(ScriptComplileMode scriptsMode, string[]? referenceFiles, bool emptyScript, string ghPassedFilePath = "", bool? langInCN = null)
            : this(scriptsMode, referenceFiles,
                  emptyScript ? GhEditorStartupPlan.Blank() : GhEditorStartup.Resolve(scriptsMode, ghPassedFilePath),
                  langInCN)
        {
        }

        /// <summary>
        /// 按已判定的启动计划建脚本源。判定本身见 <see cref="GhEditorStartup.Resolve"/> ——
        /// 这里只负责把计划填成内容,不再自己决定"该不该读那个文件"。
        /// </summary>
        public ScriptSource(ScriptComplileMode scriptsMode, string[]? referenceFiles, GhEditorStartupPlan startup, bool? langInCN = null)
        {
            if (startup == null) throw new ArgumentNullException(nameof(startup));
            ScriptsMode = scriptsMode;
            explicitLangInCN = langInCN;
            if (referenceFiles != null && referenceFiles.Length > 0)
            {
                AddReferenceFiles(referenceFiles);
            }
            Attributes.Author = GetDefaultAuthor();
            switch (startup.Kind)
            {
                case GhEditorStartupKind.BatteryScript:
                    GhScriptPackage package = startup.Package!;
                    ScriptsMode = ScriptComplileMode.GrasshopperScript;
                    m_UsingCode.Update(package.Usings);
                    MainCode.UpdateLines(package.Mains);
                    AdditionalFunctionCode.UpdateLines(package.Functions);
                    AdditionalClassCode.UpdateLines(package.Classes);
                    AddReferenceFiles(package.ExternalReferences);
                    DisplayLabel = package.DisplayLabel;
                    GH_ParamsInfos = package.Parameters;
                    HasPublicCustomizedClasses = package.HasPublicCustomizedClasses;
                    break;

                case GhEditorStartupKind.Example:
                    ExampleInitCodes.GetRandomExample(scriptsMode, out string[]? mains2, out string[]? methods, out string[]? description, out string[]? usings2);
                    m_UsingCode.Update(usings2);
                    MainCode.UpdateLines(mains2);
                    AdditionalFunctionCode.UpdateLines(methods);
                    Attributes.Description = GetDefaultDescription(description);
                    break;

                // 空电池与交接失败在**内容**上是同一件事(空骨架);区别只在编辑器要不要报错,
                // 那由 plan 的 Error 携带,不属于脚本源的职责。
                default:
                case GhEditorStartupKind.Blank:
                case GhEditorStartupKind.HandoffFailed:
                    Attributes.Description = GetDefaultDescription(null);
                    break;
            }
        }

        public string GetReferenceExistedChangedHash()
        {
            string hash = "";
            foreach (string path in ReferenceFiles)
            {
                if (string.IsNullOrEmpty(path)) continue;
                hash += $"[{path}]:[{File.Exists(path)}];";
            }
            return hash;
        }

        string[] ICompilerScript.GetReferenceAssemblies() => ReferenceFiles;

        CompileCodeUnit[] ICompilerScript.GetCodeForCompiler()
        {
            StringBuilder builder = new StringBuilder();
            builder.AppendLine("// 01");
            builder.AppendLine("// 02");
            foreach (string _ in ReferenceFiles) builder.AppendLine("// ref");

            foreach (CodeBlock block in AllCodeBlocks)
            {
                AppendCodeBlock(builder, block);
            }
            return new CompileCodeUnit[] { new CompileCodeUnit(builder.ToString(), "") };
        }

        public GhParameterDescriptor[] GH_ParamsInfos { get; set; } = Array.Empty<GhParameterDescriptor>();
        public bool HasPublicCustomizedClasses { get; set; } = false;

        /// <summary>Apply one successful editor parse, including its compile metadata.</summary>
        public void ApplySyntaxResult(SyntaxConvertResult result, out bool modeChanged)
        {
            if (result == null) throw new ArgumentNullException(nameof(result));
            if (!result.Result) throw new ArgumentException("Cannot apply an unsuccessful syntax result.", nameof(result));
            SetUsingCode(result.Usings);
            MainCode.UpdateLines(result.Mains);
            AdditionalFunctionCode.UpdateLines(result.Functions);
            AdditionalClassCode.UpdateLines(result.Classes);
            SetReferenceFiles(result.ReferenceDirectives);
            UpdateScriptMode(result.CompileMode, out modeChanged);
            GH_ParamsInfos = result.GH_ParameterInfo;
            HasPublicCustomizedClasses = result.HasPublicCustomizedClasses;
        }

        void ICompilerScript.OnCompileSuccess(CompiledResult result)
        {
            if (ScriptsMode == ScriptComplileMode.GrasshopperScript)
            {
                GhScriptPackageIO.Write(
                    GhScriptPackageIO.GetSameScriptPath(result.DllPath),
                    new GhScriptPackage()
                    {
                        Usings = m_UsingCode.CurrentUsingCode(ScriptsMode).Lines,
                        Mains = MainCode.Lines,
                        Functions = AdditionalFunctionCode.Lines,
                        Classes = AdditionalClassCode.Lines,
                        ExternalReferences = ReferenceFiles,
                        Parameters = GH_ParamsInfos,
                        HasPublicCustomizedClasses = HasPublicCustomizedClasses,
                        DisplayLabel = DisplayLabel,
                    });
            }
        }

        public string GetCodeForScriptEditor()
        {
            StringBuilder builder = new StringBuilder();
            builder.AppendLine(Local.RunningInChinese ? $"//AiMo 版本：{Version.version}" : $"//AiMo Release Version: {Version.version}");
            builder.AppendLine(Local.RunningInChinese ?
                "//在using前添加外部文件引用，比如 #r \"<这里是外部文件完整路径>\" [F5] 刷新" :
                "//Add external reference before all usings. Such as #r \"<Here is the full path of assembly file>\" [F5] to refresh");
            foreach (string referenceFile in ReferenceFiles)
            {
                builder.AppendLine($"#r \"{referenceFile}\"");
            }
            foreach (CodeBlock block in AllCodeBlocks)
            {
                AppendCodeBlock(builder, block);
            }
            return builder.ToString();
        }

        public void SetAuthorAndDescription(string authors, string descriptions)
        {
            Attributes.Author = authors;
            Attributes.Description = descriptions;
        }

        public void SetUsingCode(IEnumerable<string> lines)
        {
            m_UsingCode.Update(lines);
        }

        public void SetUsingCode(string text)
        {
            SetUsingCode(Utils.Split(Utils.FixNewlines(text)));
        }

        public string GetUsingsCode()
        {
            return m_UsingCode.CurrentUsingCode(ScriptsMode).ToString();
        }

        public string GetCompatibleIOUsings()
        {
            List<string> result = new List<string>();
            foreach (string line in m_UsingCode.CurrentUsingCode(ScriptsMode).Lines)
            {
                if (line.Contains("using AiMoCore;")) continue;
                if (line.StartsWith("//")) continue;
                result.Add(line);
            }
            return string.Join("\r\n", result);
        }

        public void ComputeRunningHashCode(StringBuilder writer)
        {
            writer.Append("Main");
            writer.Append(MainCode.ToString());
            writer.Append("AdditionalClass");
            writer.Append(AdditionalClassCode.ToString());
            writer.Append("AdditionalFunc");
            writer.Append(AdditionalFunctionCode.ToString());
            writer.Append("Usings");
            writer.Append(m_UsingCode.CurrentUsingCode(ScriptsMode).ToString());
            writer.Append("ReferenceAssemblies");
            writer.Append(ReferenceFiles.Length);
            writer.Append("Author");
            writer.Append(Attributes.Author);
            writer.Append("Description");
            writer.Append(Attributes.Description);
            foreach (string file in ReferenceFiles)
            {
                writer.Append(file);
            }
        }

        public void AddReferenceFiles(string[] dllFiles)
        {
            HashSet<string> newDllFiles = ReferenceFiles.Concat(dllFiles).ToHashSet();
            ReferenceFiles = newDllFiles.ToArray();
        }

        public void UpdateScriptMode(ScriptComplileMode mode, out bool modeChanged)
        {
            modeChanged = mode != ScriptsMode;
            ScriptsMode = mode;
        }

        public void SetReferenceFiles(string[] dllFiles)
        {
            ReferenceFiles = dllFiles.ToHashSet().ToArray();
        }

        string GetDefaultDescription(string[]? description)
        {
            string line = Local.Get("Create date: ", LangInCN) + $"[{DateTime.Now:yyyy-MM-dd HH:mm:ss}]";
            if (description == null)
            {
                return line;
            }
            return string.Join("\r\n", description.Append(line));
        }

        string GetDefaultAuthor()
        {
            return AiMo.Compile.Hosting.ServerHelper.WindowsUserName;
        }

        public string GetScriptHash() => Utils.ComputeScriptHash(this);

        static void AppendCodeBlock(StringBuilder builder, CodeBlock codeBlock)
        {
            if (codeBlock.IsEmpty) return;
            foreach (var line in codeBlock.Lines)
            {
                builder.AppendLine(line);
            }
        }
    }
}
