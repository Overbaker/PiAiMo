// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: Rhino 端启动器，解析编辑器路径 → 建立 PipeServer → 拉起 AiMo.Editor.exe。
// 顺序是先解析后建会话：反过来的话，路径解析失败每走一次就留下一条无人连接的管道。

using AiMo.Common.Transport;
using AiMo.Common.Paths;
using AiMo.Rhino.Pipeline;
using Rhino;
using System;
using System.IO;
using System.Reflection;

namespace AiMo.Rhino.Main
{
    class AimoStartExternal
    {
        public static bool RunCommand(RhinoDoc doc)
        {
            return SessionHost.Instance.RunCurrentCommand(doc);
        }
        public AimoStartExternal()
        {
            SessionHost.Instance.EnsureStarted();
        }
        public void StartAimoScript()
        {
            // **先解析编辑器路径,再建会话。** 反过来的话,路径解析失败这条路径每走一次
            // 就留下一条无人连接的管道 —— 而它在真机上是常态而非例外(路径错时每次都失败)。
            string aimoAppExe = SessionHost.Instance.GetAiMoEditorExePath();
            if (string.IsNullOrEmpty(aimoAppExe))
            {
                RhinoApp.WriteLine(
                    $"Cannot find AiMo Editor ({DeploymentLayout.EditorExecutableName}) next to the AiMo plug-in.\n" +
                    "The AiMo plug-in may be missing files; please re-install AiMo.");
                RhinoApp.SetCommandPrompt("AiMo could not start. See command history for details; correct the problem and run AiMo again.");
                return;
            }

            string pipeName;
            try
            {
                pipeName = SessionHost.Instance.CreateSession(out _, out _);
            }
            catch (Exception ex)
            {
                // Keep the stable code for diagnostics and show an actionable recovery step.
                string code;
                RhinoApp.WriteLine(ControlPipeProtocol.TryParseErrorResponse(ex.Message, out code, out _)
                    ? StartupFailureMessage(code)
                    : StartupFailureMessage(ControlPipeProtocol.StatusSessionAllocationFailed));
                RhinoApp.SetCommandPrompt("AiMo could not start. See command history for details; correct the problem and run AiMo again.");
                return;
            }

            try
            {
                // Process.Start 失败是**抛**不是返回 null(先前那个 null 判断从来不会命中);
                // 而这段先前不在任何 catch 里,于是异常直接抛穿 Rhino 的命令框架。
                System.Diagnostics.Process.Start(aimoAppExe, pipeName);
            }
            catch (Exception ex)
            {
                SessionHost.Instance.AbandonSession(pipeName);
                RhinoApp.WriteLine(StartupFailureMessage("0090") + "\n" + ex.Message);
                RhinoApp.SetCommandPrompt("AiMo could not start. See command history for details; correct the problem and run AiMo again.");
            }
        }

        private static string StartupFailureMessage(string code)
        {
            string action;
            switch (code)
            {
                case ControlPipeProtocol.StatusTargetDocumentNotFound:
                    action = "Open the intended Rhino document, then run AiMo again."; break;
                case ControlPipeProtocol.StatusAmbiguousTargetDocumentName:
                    action = "Activate the intended Rhino document or give it a unique name, then run AiMo again."; break;
                case ControlPipeProtocol.StatusSessionAllocationFailed:
                    action = "Close unused AiMo editor windows and run AiMo again; if this persists, restart Rhino."; break;
                case ControlPipeProtocol.StatusControlPipeBusy:
                    action = "Wait for the current AiMo request to finish, then run AiMo again."; break;
                case ControlPipeProtocol.StatusControlPipeUnavailable:
                    action = "Restart Rhino to restore the AiMo connection, then run AiMo again."; break;
                case ControlPipeProtocol.StatusUnknownRequest:
                    action = "Check that the plug-in and Editor come from the same AiMo release, then run AiMo again."; break;
                case ControlPipeProtocol.StatusUnauthorizedClient:
                    action = "Start AiMo from your signed-in Windows account, then run AiMo again."; break;
                case "0090":
                    action = "Check that AiMo.Editor.exe is present and allowed to run, then repair the AiMo installation and try again."; break;
                default:
                    action = "Check command history for details, then repair the AiMo installation and restart Rhino before retrying."; break;
            }
            return $"AiMo could not start. {action} ({code})";
        }
    }
}

