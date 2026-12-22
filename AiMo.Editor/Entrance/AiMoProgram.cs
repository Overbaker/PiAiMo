// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 编辑器进程的应用服务:持有宿主会话、编译引用集与所有已打开窗口。
using AiMo.Common.Paths;
using AiMo.Compile;
using AiMo.Compile.CodeScripts;

using AiMo.Editor.MainActions;
using AiMo.Compile.Mode;
using AiMo.Compile.Connect;
using AiMo.Compile.Hosting;
using AiMo.Editor.Windows;
using System.IO;
using System.Windows;

namespace AiMo.Editor.Entrance
{
    class AiMoProgram
    {
        static AiMoProgram? _Instance;
        public static AiMoProgram Instance => _Instance ?? throw new Exception("Debug: AiMoProgram Instance cannot be null");

        readonly List<IAiMoWindow> aimoWindows = new List<IAiMoWindow>();
        bool inited;

        public AiMoProgram(ExecuterMode openMode, string ghPassedFilePath, HostSession? host)
        {
            _Instance = this;
            AiMoExecuterMode = openMode;
            ScriptFileFromGH = ghPassedFilePath;
            Host = host;
        }

        public ExecuterMode AiMoExecuterMode { get; }
        public string ScriptFileFromGH { get; }

        /// <summary>已握手的宿主会话;无宿主(只读编译模式)时为 null。</summary>
        public HostSession? Host { get; }

        /// <summary>
        /// 编辑器进程绑定的宿主上下文。编辑器天生「一进程一宿主」,故整个进程共用一份;
        /// 但它是**不可变值**而非可变全局 —— 值本身不会被后来的握手改写。
        /// </summary>
        public CompilationContext CompilationContext { get; private set; } =
            new CompilationContext("", Array.Empty<string>(), AiMo.Compile.Localization.Local.RunningInChinese);

        /// <summary>
        /// 建立编译引用集。有宿主时用宿主握手给出的真实程序集路径;无宿主时退到本地安装目录旁的三个程序集
        /// —— 那是「只能编译 DLL、不能在 Rhino 里跑」的只读模式,不是执行路径的回落。
        /// </summary>
        public bool Init(string startupPath, out string error)
        {
            if (Host != null)
            {
                // **核心 BCL 引用集必须一并传下去。** 先前这里只传了版本与宿主 SDK 引用集,
                // 后两个参数用默认值(null / Unknown) —— 于是 CoreReferenceSource 恒为
                // CompilerProcessFallback,编译器拿**编辑器自己的 .NET 8 底座**去编。
                // 给 net8 宿主同代、碰巧能用;给 net48(Rhino 7)宿主就编出一个装不上的 DLL:
                // 「编译耗时 0.4 秒」之后运行期报
                // `Could not load file or assembly 'System.Private.CoreLib, Version=8.0.0.0'`。
                // 2026-09-02 windows-test-host 真机实测。
                //
                // Router 侧早已这么传(RouterExecutionService.cs:313-316),编辑器侧漏了 ——
                // 又一次「一条通道修好、另一条没跟上」。
                CompilationContext = new CompilationContext(
                    Host.HostVersion,
                    Host.HostAssemblyPaths,
                    AiMo.Compile.Localization.Local.RunningInChinese,
                    Host.HostCoreAssemblyPaths.Length == 0 ? null : Host.HostCoreAssemblyPaths,
                    Host.HostRuntime);

                // 跨代且宿主没上报核心引用集 ⇒ **失败,不猜**。与 Router 同一条规则
                // (RouterExecutionService.cs:318-327):宁可在这里说清楚,也不要编出一个
                // 装载期才炸、而错因指向别处的产物。
                if (CompilationContext.CoreReferenceSource == CoreReferenceSource.CompilerProcessFallback
                    && Host.HostRuntime == AiMo.Common.Execution.HostRuntimeFlavor.NetFramework48)
                {
                    error = "The .NET Framework host did not report its core reference set; "
                        + "compiling against the editor's own .NET 8 core would produce an assembly it cannot load.";
                    return false;
                }

                inited = true;
                error = "";
                return true;
            }

            DirectoryInfo startUpDirectory = new DirectoryInfo(startupPath);
            if (!startUpDirectory.Exists || startUpDirectory.Parent == null || !startUpDirectory.Parent.Exists)
            {
                error = "Cannot get parent directory from startup path: " + startupPath;
                return false;
            }
            // 插件不在编辑器的父目录里,而在父目录的 TFM 子目录下(M3 双产物起:
            // 编辑器在 <根>/lib/,插件在 <根>/net8/ 或 <根>/net48/)。
            // 这是「宿主找编辑器」那条断链的**反向** —— 同一次布局变更把两个方向都打断了,
            // 而这一向只在无宿主的只读编译模式下可达,所以一直没人撞到。
            // 布局知识只有一处：AiMo.Common 的 DeploymentLayout。
            // 先前这里自己拼 `<父目录>/AiMo.Rhino.rhp`，与宿主侧那两处各写一遍 —— 那正是
            // 2026-08 改布局时「两个方向同时断掉」的成因。
            string pluginPath = AiMo.Common.Paths.DeploymentLayout.LocateRhinoPlugin(startupPath);
            if (pluginPath.Length == 0)
            {
                error = $"{AiMo.Common.Paths.DeploymentLayout.RhinoPluginFileName} not found near {startupPath}";
                return false;
            }

            string[] locations =
            {
                Path.Combine(startupPath, "RhinoCommon.dll"),
                Path.Combine(startupPath, "AiMo.Compile.dll"),
                pluginPath,
            };
            foreach (string location in locations)
            {
                if (!File.Exists(location))
                {
                    error = $"{location} is not existed";
                    return false;
                }
            }
            // 只读编译模式:没有活宿主,故版本标记为 offline,与真实宿主编译出的产物可区分。
            CompilationContext = new CompilationContext("offline", locations, AiMo.Compile.Localization.Local.RunningInChinese);
            inited = true;
            error = "";
            return true;
        }

        public bool Start(string filePath, out string error)
        {
            if (!inited)
            {
                error = "Debug: Program is not inited";
                return false;
            }
            ExternalSettings.Load();
            if (!OpenNewAimoScriptForm(filePath, out error)) return false;

            new Thread(PathManager.ClearCaches).Start();
            return true;
        }

        /// <summary>宿主视口截图(用于保存脚本时的缩略图);无宿主或失败时为 null。</summary>
        internal System.Drawing.Bitmap? TakeScreenShot
        {
            get
            {
                if (Host == null) return null;
                string base64 = Host.ScreenShotAsync(800, 800).GetAwaiter().GetResult();
                if (string.IsNullOrEmpty(base64)) return null;
                using var stream = new MemoryStream(Convert.FromBase64String(base64), false);
                return new System.Drawing.Bitmap(System.Drawing.Image.FromStream(stream));
            }
        }

        #region Create Forms

        public bool OpenNewAimoScriptForm(string filePath, out string error)
        {
            bool opened = false;
            string failure = "";
            Application.Current.Dispatcher.InvokeAsync(() =>
            {
                try
                {
                    // 无文件路径 = 首个窗口。它显示什么由 GH 侧是否交接了脚本包决定 ——
                    // `ScriptFileFromGH` 从 2026-09 的重构起就只被赋值、无人读取,
                    // 双击电池因此永远开出随机示例。判定交给纯函数,这里只把结果转出去。
                    IAiMoWindow window = string.IsNullOrEmpty(filePath)
                        ? WindowStarter.OpenNewScriptWindow(GhEditorStartup.Resolve(
                            AiMoExecuterMode == ExecuterMode.Grasshopper
                                ? ScriptComplileMode.GrasshopperScript
                                : ScriptComplileMode.RhinoScript,
                            ScriptFileFromGH))
                        : WindowStarter.OpenNewScriptWindow(filePath);
                    aimoWindows.Add(window);
                    opened = true;
                }
                catch (Exception ex)
                {
                    failure = ex.FormatException();
                }
            }).Wait();
            error = failure;
            return opened;
        }

        #endregion

        #region All windows state control

        /// <summary>更新所有 Windows 的语言与登录状态。</summary>
        public void UpdateAllWindowState()
        {
            foreach (IAiMoWindow window in aimoWindows.ToArray())
            {
                if (window.CloseActived)
                {
                    aimoWindows.Remove(window);
                    continue;
                }
                window.UpdateState();
            }
        }

        public bool GetLastScriptWindowsBounds(out Rect bounds)
        {
            bounds = Rect.Empty;
            foreach (IAiMoWindow window in aimoWindows.ToArray())
            {
                if (!window.CloseActived && window is Windows.Scripts.ScriptWindow scriptWindow)
                {
                    bounds = scriptWindow.RestoreBounds;
                }
            }
            return !bounds.IsEmpty;
        }

        #endregion
    }
}
