// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: WPF 编辑器入口。skill 执行已整体搬到无窗口 CLI(AiMoWindows.exe),此处只剩交互式编辑器。
using AiMo.Common.Grasshopper;
using AiMo.Compile.CodeScripts.IO;
using AiMo.Editor.Entrance;
using AiMo.Compile.Localization;
using AiMo.Editor.MainActions;
using AiMo.Compile.Mode;
using AiMo.Compile.Connect;
using AiMo.Editor.Notices;
using AiMo.Compile.Hosting;
using System.IO;
using System.Windows;

namespace AiMo.Editor
{
    /// <summary>
    /// Interaction logic for App.xaml
    /// </summary>
    partial class App : Application
    {
        static string StartupPath { get; } = AppDomain.CurrentDomain.BaseDirectory;

        /// <summary>
        /// 启动参数只剩三种:无参(只读编译器) / 脚本文件路径 / 宿主给的会话管道名。
        /// skill 执行不借道 WPF —— 它由常驻的 `AiMo.Router` 承担(先前是 `AiMoWindows.exe --skill-run`,
        /// 该 CLI 已随本次改动删除)。编辑器与 router 是两条独立的路径,各自直连宿主的会话管道。
        /// </summary>
        protected override void OnStartup(StartupEventArgs e)
        {
            string[] args = e.Args;

#if DEBUGWITHRHINO
#warning 现在是Debug Rhino Pipeline 模式
            args = new string[] { "AimoPipe_123456" };
#endif
#if DEBUGGH
#warning 现在是Debug GH Pipeline 模式
            args = new string[] { "AimoPipe_GH_123456" };
#endif

            if (args.Length == 0)
            {
                Open(ExecuterMode.None, null, "");
                base.OnStartup(e);
                return;
            }

            string first = args[0];
            if (CodeIO.IsValidAiMoScriptFilePath(first) && File.Exists(first))
            {
                Open(ExecuterMode.None, null, "", filePath: first);
                base.OnStartup(e);
                return;
            }

            bool grasshopper = first.StartsWith("AimoPipe_GH_");
            // **不在这里探测文件是否存在。** 先前缺文件就把路径清成空串,于是"电池交接了但读不到"
            // 与"根本没有电池"变成同一种情况,两者都落到随机示例 —— 一次真正的交接故障被静默吞掉。
            // 存在性与合法性统一由 GhEditorStartup.Resolve 判定,缺文件是 HandoffFailed,不是 Example。
            string ghScriptFilePath = grasshopper
                ? GhScriptPackageIO.GetFileNameFromPipeName(first)
                : "";

            HostSession session;
            try
            {
                session = HostSession.ConnectAsync(first).GetAwaiter().GetResult();
            }
            catch (Exception ex)
            {
                MessageBox.Show($"Cannot build connection to AiMo3D.\r\n   {ex.FormatException()}");
                throw new ApplicationException("Interupt Startup: Cannot build connection to AiMo3D");
            }

            Open(grasshopper ? ExecuterMode.Grasshopper : ExecuterMode.Rhino, session, ghScriptFilePath);
            base.OnStartup(e);
        }

        static void Open(ExecuterMode openMode, HostSession? session, string ghPassedFilePath, string filePath = "")
        {
            if (openMode == ExecuterMode.None)
            {
                Attentions.AttentionContent = Local.Get("If you open AiMo not through the \"AiMo\" command in Rhino, you can only compile DLLs but not run scripts within Rhino.");
            }

            AiMoProgram entrance = new AiMoProgram(openMode, ghPassedFilePath, session);
            if (!entrance.Init(StartupPath, out string initError))
            {
                MessageBox.Show($"Cannot init aimo app: {initError}");
                throw new ApplicationException("Interupt Startup: Cannot init aimo app");
            }
            if (!entrance.Start(filePath, out string startError))
            {
                MessageBox.Show($"Cannot start aimo app {filePath}.\r\n    {startError}");
                throw new ApplicationException("Interupt Startup: Cannot Open AiMo Window");
            }
        }

        protected override void OnExit(ExitEventArgs e)
        {
            base.OnExit(e);
            AiMoProgram.Instance.Host?.Dispose();
            Current.Shutdown();
        }
    }
}
