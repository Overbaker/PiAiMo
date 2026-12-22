// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 编辑器窗口的创建入口。skill-run 窗口(含 ShowSilently/AutoRun 分支)已随无窗口 CLI 一并删除。
using AiMo.Compile.CodeScripts;
using AiMo.Compile.CodeScripts.IO;
using AiMo.Editor.Entrance;
using AiMo.Compile.Localization;
using AiMo.Compile.Mode;
using AiMo.Editor.Windows;
using System.IO;
using System.Windows;
using AiMo.Editor.CodeScripts;

namespace AiMo.Editor.MainActions
{
    static class WindowStarter
    {
        public static void ShowInRandomLocation(this Window window)
        {
            Random random = new Random();
            if (AiMoProgram.Instance.GetLastScriptWindowsBounds(out Rect bounds))
            {
                int count = random.Next(20, 60);
                window.Left = bounds.Left + count;
                window.Top = bounds.Top - count;
                window.Width = bounds.Width;
                window.Height = bounds.Height;
            }
            else
            {
                window.Left = random.Next(100, 1080);
                window.Top = random.Next(100, 500);
            }
            window.Show();
        }

        static ScriptComplileMode CurrentMode =>
            AiMoProgram.Instance.AiMoExecuterMode == ExecuterMode.Grasshopper
                ? ScriptComplileMode.GrasshopperScript
                : ScriptComplileMode.RhinoScript;

        /// <summary>
        /// 按已判定的启动计划打开一个编辑器窗口。
        ///
        /// **判定不在这里。** 先前这里写死 `new ScriptSource(CurrentMode, null, emptyScripts)`,
        /// 把 `ScriptSource` 那个可选的 `ghPassedFilePath` 参数整个漏掉了 —— 于是 GH 电池交接过来的
        /// 脚本包从来没有被读过,每次双击电池都开出一段随机示例。判定现在住在
        /// <see cref="GhEditorStartup.Resolve"/>(纯函数、有测试钉住),本方法只负责转发,没有可错的余地。
        /// </summary>
        public static IAiMoWindow OpenNewScriptWindow(GhEditorStartupPlan startup)
        {
            ScriptSource scriptSource = new ScriptSource(CurrentMode, null, startup);
            Windows.Scripts.ScriptWindow scriptWindow = new Windows.Scripts.ScriptWindow(
                new ScriptManager(AiMoProgram.Instance.Host, scriptSource, ""));
            ShowInRandomLocation(scriptWindow);
            scriptWindow.InitializeEditor();
            if (startup.Kind == GhEditorStartupKind.HandoffFailed)
            {
                // 说出来,不要拿空白冒充正常。用打印区而不是模态框:
                // 这条链路上弹无父窗体的模态框会把宿主锁死(sweep 11.20)。
                scriptWindow.PrintDebug(
                    Local.Get("Cannot read the script handed over by the AiMo component; opened a blank script instead.")
                    + Environment.NewLine + startup.HandoffPath
                    + Environment.NewLine + startup.Error);
            }
            return scriptWindow;
        }

        /// <summary>从已有文件打开一个编辑器窗口。</summary>
        /// <exception cref="Exception">Open Error</exception>
        public static IAiMoWindow OpenNewScriptWindow(string filePath)
        {
            if (!File.Exists(filePath)) throw new Exception(Local.Get("File not exist ") + filePath);
            ScriptSource scriptSource = new ScriptSource(CurrentMode, null, GhEditorStartupPlan.Blank());
            if (!CodeIO.FromBytes(File.ReadAllBytes(filePath), scriptSource, out string error))
            {
                throw new Exception(error);
            }
            Windows.Scripts.ScriptWindow scriptWindow = new Windows.Scripts.ScriptWindow(
                new ScriptManager(AiMoProgram.Instance.Host, scriptSource, filePath));
            ShowInRandomLocation(scriptWindow);
            scriptWindow.InitializeEditor();
            scriptWindow.PrintDebug(Local.Get("Opened code from:") + Environment.NewLine + Path.GetFileName(filePath));

            ExecuterMode executerMode = AiMoProgram.Instance.AiMoExecuterMode;
            if (scriptSource.ScriptsMode == ScriptComplileMode.RhinoScript && executerMode == ExecuterMode.Grasshopper)
            {
                MessageBox.Show(scriptWindow, Local.Get("You are opening a Rhino command AiMoScript in AiMo Grasshopper.\nThe code cannot be send to run in Grasshopper."), Local.Get("Warning"));
            }
            else if (scriptSource.ScriptsMode == ScriptComplileMode.GrasshopperScript && executerMode == ExecuterMode.Rhino)
            {
                MessageBox.Show(scriptWindow, Local.Get("You are opening a Grasshopper C# Component AiMoScript in AiMo Rhino.\nThe code cannot be send to run as a Rhino AiMo command."), Local.Get("Warning"));
            }
            return scriptWindow;
        }
    }
}
