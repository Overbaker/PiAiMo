// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 脚本结构与管理（ScriptManager）
// 评价: 结构清晰
// 建议: 可增加缓存与校验
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using AiMo.Common.Abstractions;
using AiMo.Compile.Connect;
using AiMo.Compile.CodeScripts.Analysis;
using AiMo.Compile.CodeScripts.IO;
using AiMo.Compile;
using AiMo.Editor.Entrance;
using AiMo.Compile.Localization;
using AiMo.Editor.MainActions;
using AiMo.Compile.Mode;
using AiMo.Editor.Windows.SaveCode;
using Microsoft.CodeAnalysis;
using Microsoft.Win32;
using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Windows;
using AiMo.Compile.CodeScripts;

// 本文件在编辑器工程里，命名空间随工程走；编译期那侧的同名命名空间经 using 引入。
namespace AiMo.Editor.CodeScripts
{
    /// <summary>
    /// 编写这个类，就是为了隔离Window和Form与Scripts的操作。前端所有操作，都通过这个类来进行
    /// 包括：
    ///     获取参考Assemblies
    /// </summary>
    class ScriptManager(HostSession? host, ScriptSource scriptSource, string filePath) : IDisposable
    {

        public ScriptSource Script { get; private set; } = scriptSource;
        string savePath = filePath;
        HostSession? Host { get; } = host;
        string CodeSaveHash { get; set; } = "";

        public delegate void StringEventHandler(string text);
        public event StringEventHandler? OnSavePathChanged;
        public string SavePath
        {
            get => savePath;
            private set
            {
                if (savePath != value)
                {
                    savePath = value;
                    OnSavePathChanged?.Invoke(value);
                }
            }
        }
        public bool HasSavePath => !string.IsNullOrEmpty(savePath);
        public bool NotSave => Script.GetScriptHash() != CodeSaveHash;
        public ScriptComplileMode CompileMode => Script.ScriptsMode;
        public delegate void CompileModeChangeEventHandler(ScriptComplileMode mode);
        public event CompileModeChangeEventHandler? CompileModeChanged;

        public void SetSaveCodeHash()
        {
            CodeSaveHash = Script.GetScriptHash();
        }

        public void ResetToNew()
        {
            Script = new ScriptSource(Script.ScriptsMode, null, true);
            SavePath = "";
            SetSaveCodeHash();
        }

        #region Append Code

        public void AppendOnLoadCode()
        {
            string[] currentFunctionLines = Script.AdditionalFunctionCode.Lines;

            foreach (string line in currentFunctionLines)
            {
                if (line.Trim().StartsWith("//")) continue;
                if (line.Contains("override void OnLoad()"))
                {
                    return;
                }
            }
            List<string> linesFunctions = new List<string>()
            {
                "",
                "  //当载入代码时",
                "  public override void OnLoad()",
                "  {",
                "    //在运行按钮点击后，Rhino会先载入代码，然后运行Main函数。",
                "    //当载入时运行这个函数，只会运行一次。可以用于添加Event等",
                "  }",
                "",
            };
            linesFunctions.AddRange(currentFunctionLines);
            Script.AdditionalFunctionCode.UpdateLines(linesFunctions);
        }


        #endregion

        #region Compile and Run

        public string CurrentCodeText() => Script.GetCodeForScriptEditor();

        #endregion

        #region Open Save Share

        string ReferenceDirectiveChangedHash = "";//First Time sync must trigger this to change, if there is reference directives
        public string[] ExternalReferencesLocations => Script.ReferenceFiles;
        public void SyncModifyToScript(SyntaxConvertResult result, out bool referenceDirectiveChanged)
        {
            Script.ApplySyntaxResult(result, out bool modeChanged);
            if (modeChanged)
            {
                CompileModeChanged?.Invoke(result.CompileMode);
            }
            string referenceDirectiveChangedHash = Script.GetReferenceExistedChangedHash();
            referenceDirectiveChanged = ReferenceDirectiveChangedHash != referenceDirectiveChangedHash;
            ReferenceDirectiveChangedHash = referenceDirectiveChangedHash;
        }


        public bool PerformOpen(out string error)
        {
            // 实现打开脚本的逻辑
            ExternalSettings.Load();
            string initialDirectory = ExternalSettings.ScriptsFolderWithHistory;
            CodeIO.RepairExtensions(initialDirectory);
            OpenFileDialog dialog = new OpenFileDialog()
            {
                InitialDirectory = initialDirectory,
                RestoreDirectory = true,
                Filter = $"AiMo Script File|*{CodeIO.Extension};*.AimoScipts",
                Title = Local.Get("Open AiMo Script"),
                DefaultExt = CodeIO.Extension,
                CheckFileExists = true,
                Multiselect = false,
            };

            if (dialog.ShowDialog() == true)
            {
                string filePath = dialog.FileName;
                string directory = Path.GetDirectoryName(filePath) ?? "";

                if (directory != initialDirectory)
                {
                    CodeIO.RepairExtensions(directory, ref filePath);
                    ExternalSettings.ScriptsFolderWithHistory = directory;
                    ExternalSettings.Save();
                }
                return AiMoProgram.Instance.OpenNewAimoScriptForm(filePath, out error);
            }
            else
            {
                error = Local.Get("Cancel");
                return false;
            }
        }
        public ShareSaveResult ShowShareSaveInfo(SaveMode saveMode)
        {
            string shareKey = "";
            ShareSaveResult saveResult = new ShareSaveResult(
                SavePath, Script.Attributes.Author,
                Script.Attributes.Description,
                Script.Attributes.CodeName,
                shareKey);

            bool showWindow;
            switch (saveMode)
            {
                case SaveMode.Save:
                    // Save时，空路径才显示Window，否则直接保存
                    showWindow = string.IsNullOrEmpty(SavePath);
                    break;
                default:
                    showWindow = true;
                    break;
            }
            if (showWindow)
            {
                SaveCodeWindow saveCodeWindow = new SaveCodeWindow(saveMode, saveResult);
                saveCodeWindow.ShowDialog();
                Script.Attributes.Author = saveResult.Author;
                Script.Attributes.Description = saveResult.Description;
            }
            else
            {
                saveResult.OK = true;
            }
            return saveResult;
        }

        public bool PerformSave(ShareSaveResult saveResult, out string printInfo)
        {
            printInfo = "";
            try
            {
                var image = AiMoProgram.Instance.TakeScreenShot;
                if (image != null) Script.Attributes.ScreenShot = image;
            }
            catch
            {
                printInfo += "Cannot get saving screenShot." + Environment.NewLine;
            }
            Script.Attributes.Author = saveResult.Author;
            Script.Attributes.Description = saveResult.Description;
            Script.Attributes.CodeName = saveResult.CodeName;

            if (string.IsNullOrWhiteSpace(saveResult.SavePath))
            {
                printInfo = "Cannto save with savePath empty";
                return false;
            }

            if (saveResult.OK)
            {
                if (SaveToFile(saveResult.SavePath, out string error))
                {
                    printInfo += Local.Get("Saved code to file:") + Environment.NewLine + saveResult.SavePath;
                    SavePath = saveResult.SavePath;
                    return true;
                }
                else
                {
                    printInfo += Local.Get("Save Error:") + Environment.NewLine + error;
                }
            }
            return false;
        }
        bool SaveToFile(string path, out string error)
        {
            try
            {
                FileInfo file = new FileInfo(path);
                if (file.Directory == null) throw new Exception("Cannot save file without directory " + path);
                if (!file.Directory.Exists) file.Directory.Create();
                byte[] bytes = CodeIO.GetBytes(Script, true);
                string tempPath = path + ".tmp";
                try
                {
                    File.WriteAllBytes(tempPath, bytes);
                    File.Move(tempPath, path, true); // overwrite: true 实现原子替换
                }
                catch
                {
                    // 清理临时文件
                    try { File.Delete(tempPath); } catch { }
                    throw;
                }
                // 文件替换成功后才更新内部状态
                SavePath = path;
                SetSaveCodeHash();
                error = "";
                return true;
            }
            catch (Exception e)
            {
                error = e.Message;
                return false;
            }
        }
        /// <summary>
        /// Description 和 Authors 更新并不会被同步
        /// </summary>
        public void CheckNotSave(Window owner, out bool cancel, out string printInfo)
        {
            CheckNotSave(owner, out cancel, out _, out printInfo);
        }

        /// <summary>
        /// Description 和 Authors 更新并不会被同步。
        /// saved 为 true 表示用户选择了保存且保存成功。
        /// </summary>
        public void CheckNotSave(Window owner, out bool cancel, out bool saved, out string printInfo)
        {
            printInfo = "";
            cancel = false;
            saved = false;
            if (NotSave)
            {
                switch (MessageBox.Show(owner, Local.Get("Your code not saved. Save before continue?"), Local.Get("Warning"), MessageBoxButton.YesNoCancel))
                {
                    case MessageBoxResult.Yes:
                        cancel = !PerformSave(ShowShareSaveInfo(SaveMode.Save), out printInfo);
                        saved = !cancel;
                        break;
                    case MessageBoxResult.Cancel:
                        printInfo = Local.Get("Cancel");
                        cancel = true;
                        return;
                    case MessageBoxResult.No:
                    default:
                        return;
                }
            }
        }


        #endregion

        #region Save Points

        /// <summary>
        /// 写入保存点（best-effort，不阻断关闭流程）。
        /// 路径格式：%APPDATA%\AimoRhino\SavePoints\{Runtime}\{HostName}\{yyyy-MM-dd}\{HHmmss}__{reason}__{label}.AiMoScript
        /// </summary>
        public void WriteSavePoint(string reason)
        {
            try
            {
                string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
                string savePointsRoot = Path.Combine(appData, "AimoRhino", "SavePoints");

                // 确定运行时类型子目录
                string runtimeDir = Script.ScriptsMode == ScriptComplileMode.GrasshopperScript
                    ? "Grasshopper" : "Rhino";

                // 宿主文件名（如果有 SavePath 则用它，否则用 Untitled）
                string hostName = HasSavePath
                    ? Path.GetFileNameWithoutExtension(SavePath)
                    : "Untitled";
                // 清理非法文件名字符
                foreach (char c in Path.GetInvalidFileNameChars())
                    hostName = hostName.Replace(c, '_');
                if (hostName.Length > 40) hostName = hostName.Substring(0, 40);

                string dateDir = DateTime.Now.ToString("yyyy-MM-dd");
                string timestamp = DateTime.Now.ToString("HHmmss");
                string label = Script?.Attributes?.CodeName ?? "script";
                foreach (char c in Path.GetInvalidFileNameChars())
                    label = label.Replace(c, '_');

                string dir = Path.Combine(savePointsRoot, runtimeDir, hostName, dateDir);
                Directory.CreateDirectory(dir);

                string fileName = $"{timestamp}__{reason}__{label}.AiMoScript";
                string filePath = Path.Combine(dir, fileName);

                byte[] bytes = CodeIO.GetBytes(Script, true);
                File.WriteAllBytes(filePath, bytes);
            }
            catch
            {
                // 保存点是 best-effort，不应阻断关闭流程
            }
        }

        #endregion

        #region Compile


        /// <summary>
        /// 编辑器自己的编译器实例:缓存只有 32 条,且**不与 router 共享条目** ——
        /// 编辑器一次只服务一个人手改一段代码,借 router 的 128 条预算既没用也会互相挤。
        /// </summary>
        readonly RhinoScriptsCompiler compiler = new RhinoScriptsCompiler(
            new CompilationCache(32), new CompilationArtifactStore(AiMo.Common.Paths.PathManager.TempDllFolder));

        /// <summary>当前产物的引用凭据。持有到下一次编译换掉它为止 —— 回收器据此知道这个 DLL 还在用。</summary>
        CompilationLease? currentArtifact;

        public MetadataReference[] AllReferences =>
            compiler.GetAllReference(Script, AiMoProgram.Instance.CompilationContext);
        string CurrentAssemblyPath { get; set; } = "";
        /// <summary>
        /// 编辑器执行:把已编译的程序集经宿主会话交给 Rhino/GH 执行,直接换回不可变的 v2 终态报告。
        /// 目标取自会话握手回传的 <see cref="HostSession.Target"/> —— 编辑器不自行选文档/组件。
        /// </summary>
        public async Task<ExecutionReport> ExecuteAsync(IDebugPrinter printer)
        {
            Guid runId = Guid.NewGuid();
            if (string.IsNullOrEmpty(CurrentAssemblyPath))
            {
                return ExecutionReport.Fault(runId, ExecutionStatus.Failed,
                    SkillErrorCodes.CompileFailed, "Cannot find assembly path to excute");
            }

            if (Script.ScriptsMode == ScriptComplileMode.ExternalAssemblies)
            {
                return ExportAssembly(runId, printer);
            }

            ExecuterMode executerMode = AiMoProgram.Instance.AiMoExecuterMode;
            if (Host == null || executerMode == ExecuterMode.None)
            {
                string readonlyMode = Local.Get("AiMo is in readonly mode, there is no Rhino or Grasshopper connected. Cannot run code.");
                printer.PrintDebug(readonlyMode);
                return ExecutionReport.Fault(runId, ExecutionStatus.Failed, SkillErrorCodes.InvalidRequest, readonlyMode);
            }
            if (executerMode == ExecuterMode.Rhino && Script.ScriptsMode == ScriptComplileMode.GrasshopperScript)
            {
                string mismatch = Local.Get("Cannot run Grasshopper script in Rhino as a Rhino AiMo command");
                printer.PrintDebug(mismatch);
                return ExecutionReport.Fault(runId, ExecutionStatus.Failed, SkillErrorCodes.InvalidRequest, mismatch);
            }
            if (executerMode == ExecuterMode.Grasshopper && Script.ScriptsMode == ScriptComplileMode.RhinoScript)
            {
                string mismatch = Local.Get("Cannot run Rhino commmand script in Grasshopper as an AiMo C# commponent");
                printer.PrintDebug(mismatch);
                return ExecutionReport.Fault(runId, ExecutionStatus.Failed, SkillErrorCodes.InvalidRequest, mismatch);
            }

            SkillRunTargetInfo? target = Host.Target;
            if (target == null)
            {
                return ExecutionReport.Fault(runId, ExecutionStatus.Failed,
                    SkillErrorCodes.TargetInfoMissing, "Session carries no resolved target.");
            }

            var request = new ExecutionRequest
            {
                RunId = runId,
                Kind = executerMode == ExecuterMode.Grasshopper ? ExecutionKind.GhCode : ExecutionKind.CSharpCode,
                Scope = executerMode == ExecuterMode.Grasshopper ? TargetScope.GhComponent : TargetScope.RhinoDocument,
                Target = new SkillRunTargetSelector
                {
                    Kind = executerMode == ExecuterMode.Grasshopper ? TargetKind.Grasshopper : TargetKind.Rhino,
                    RhinoDocumentId = target.RhinoDocumentId,
                    DocumentId = target.DocumentId,
                    InstanceId = target.InstanceId,
                    DocumentName = target.DocumentName,
                    ComponentName = target.ComponentName,
                },
                AssemblyPath = CurrentAssemblyPath,
                ExternalAssemblyPaths = Script.ReferenceFiles,
                ExpectedGeneration = target.TargetGeneration,
                DeadlineUtc = DateTimeOffset.UtcNow.AddMinutes(10),
                LangInCN = Local.RunningInChinese,
            };

            ExecutionReport report = await Host.ExecuteAsync(request, printer.PrintDebug);
            // 世代由执行侧写入,身份由会话给出 —— 整个赋回去会把世代抹成 0(见 WithGeneration)。
            report.TargetInfo = target.WithGeneration(report.TargetInfo?.TargetGeneration ?? 0);
            if (!report.Success && !string.IsNullOrEmpty(report.ErrorDetail))
            {
                printer.PrintDebug(report.ErrorDetail);
            }
            return report;
        }

        /// <summary>ExternalAssemblies 模式:不执行,只把编译产物另存为 DLL。</summary>
        ExecutionReport ExportAssembly(Guid runId, IDebugPrinter printer)
        {
            SaveFileDialog saveFileDialog = new SaveFileDialog()
            {
                FileName = HasSavePath
                    ? (Path.GetFileNameWithoutExtension(SavePath) + ".dll")
                    : ($"Assembly_Export_{DateTime.Now:MMdd}_" + Guid.NewGuid().ToString()[..3] + ".dll"),
                DefaultExt = ".dll",
                Filter = Local.Get("Dll assemblies (*.dll)|*.dll|All (*.*)|*.*"),
                RestoreDirectory = true,
                InitialDirectory = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
            };
            if (saveFileDialog.ShowDialog() != true)
            {
                printer.PrintDebug(Local.Get("Cancel"));
                return ExecutionReport.Fault(runId, ExecutionStatus.Cancelled, SkillErrorCodes.ExecutionCancelled);
            }
            string path = saveFileDialog.FileName;
            try
            {
                File.Copy(CurrentAssemblyPath, path, true);
            }
            catch (Exception ex)
            {
                printer.PrintDebug(Local.Get("Cannot save assembly file to path:") + $"\r\n{path}:\r\n{ex.Message}");
                return ExecutionReport.Fault(runId, ExecutionStatus.Failed, SkillErrorCodes.ResponseWriteFailed, ex.Message);
            }
            ActionsUtils.SelectFileInWindows(path);
            return ExecutionReport.Succeeded(runId);
        }

        /// <summary>
        /// 编译当前脚本。产物凭据持有到下一次编译为止 —— 编辑器随后要用
        /// <see cref="CurrentAssemblyPath"/> 去执行、导出、甚至保存缩略图,
        /// 期间回收器不得把它删掉,而按龄删除恰恰会在慢启动的宿主上踩中。
        /// </summary>
        public async Task<CompileOutcome> CompileAsync(CancellationToken cancellationToken = default)
        {
            if (Script.IsEmpty)
            {
                return new CompileOutcome(false, Local.Get("Empty scripts"), "");
            }
            CompilationContext context = AiMoProgram.Instance.CompilationContext;
            // 宿主版本由编译上下文给出。它先前是 ScriptAttributes 字段初始化器里读的进程静态,
            // 移除静态后必须在这里显式落下,否则新脚本会存出一个空的 RhinoVersion。
            Script.Attributes.RhinoVersion = context.HostVersion;

            Stopwatch timer = Stopwatch.StartNew();
            CompilationLease lease = await compiler.CompileAsync(Script, context, cancellationToken).ConfigureAwait(true);
            timer.Stop();

            currentArtifact?.Dispose();
            currentArtifact = lease;
            CurrentAssemblyPath = lease.Result.DllPath;

            string compileTime = lease.ServedFromCache
                ? ""
                : string.Format(Local.Get("Compiled in {0:f3} sec"), timer.Elapsed.TotalSeconds);
            return new CompileOutcome(lease.Succeeded, lease.Diagnostics, compileTime);
        }

        /// <summary>一次编辑器编译的结果:成功与否、诊断文本、给用户看的耗时(命中缓存时为空)。</summary>
        public readonly record struct CompileOutcome(bool Succeeded, string Error, string CompileTime);

        /// <summary>
        /// 关窗时放掉产物凭据。
        ///
        /// 不放就是一条真泄漏:凭据是"这个 DLL 还在用"的唯一凭证,回收器据它拒绝删除。
        /// 编辑器每开一次就攒下一张永不释放的凭据,那一组产物于是**永远**留在磁盘上 ——
        /// 而它属于一个早就关掉的窗口。
        /// </summary>
        public void Dispose()
        {
            currentArtifact?.Dispose();
            currentArtifact = null;
            CurrentAssemblyPath = "";
        }
        #endregion

    }

}
