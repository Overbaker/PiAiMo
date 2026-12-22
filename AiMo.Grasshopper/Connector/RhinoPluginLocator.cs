// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Paths;
using Rhino;
using Rhino.PlugIns;
using System;
using System.IO;
using System.Linq;

namespace AiMo.Grasshopper.Connector
{
    static class RhinoPluginLocator
    {
        /// <summary>本插件 .gha 的全路径。查不到返回空串 —— 调用方一律按「没装」处理。</summary>
        public static string CurrentAiMoGHALocation
        {
            get
            {
                return global::Grasshopper.Instances.ComponentServer.Libraries
                    .FirstOrDefault(x => x.Name == "AiMo.Grasshopper")
                    ?.Location ?? "";
            }
        }

        public static bool HasRhinoAiMoInstalled(out string exeFile)
        {
            PlugInInfo info = PlugIn.GetPlugInInfo(new Guid("38d7b5db-b410-4490-b7b3-6bd7c21dfd0a"));
            string pluginFile;
            if (info == null)
            {
                string ghaFilePath = CurrentAiMoGHALocation;
                // 按目录拼 .rhp,不按文件名做字符串替换:Replace 大小写敏感,
                // 且一旦产物改名就静默失配 —— 而失配的表现是「AiMo 没装」,指向别处。
                string ghaDirectory = SafeDirectoryOf(ghaFilePath);
                if (ghaDirectory.Length > 0)
                {
                    string possibleAiMoRhpPath = Path.Combine(ghaDirectory, DeploymentLayout.RhinoPluginFileName);
                    if (File.Exists(possibleAiMoRhpPath))
                    {
                        RhinoApp.InvokeOnUiThread(new Action(() => { TryLoadAiMoRhp(possibleAiMoRhpPath); }), null);
                    }
                }
                pluginFile = ghaFilePath;
            }
            else
            {
                pluginFile = info.FileName;
            }

            // 编辑器与插件不在同一层:插件按 TFM 落进 net48/ 或 net8/,
            // 而 lib/ 在它们的父目录。层级由 EditorLocator 向上搜索决定,不在这里硬编码。
            exeFile = DeploymentLayout.LocateEditorFromPluginFile(pluginFile);
            if (exeFile.Length == 0)
            {
                Eto.Forms.MessageBox.Show(
                    $"Cannot find AiMo Editor ({DeploymentLayout.EditorExecutableName}) near the AiMo plug-in:\n{pluginFile}\n" +
                    "The AiMo plug-in may be missing files; please re-install AiMo.");
                return false;
            }
            return true;
        }

        /// <summary>取所在目录。空串 / 非法路径一律回空串 —— 两个 TFM 上 Path 的抛法还不一样。</summary>
        static string SafeDirectoryOf(string filePath)
        {
            if (string.IsNullOrWhiteSpace(filePath))
            {
                return "";
            }
            try
            {
                return Path.GetDirectoryName(Path.GetFullPath(filePath)) ?? "";
            }
            catch (Exception)
            {
                return "";
            }
        }

        static void TryLoadAiMoRhp(string rhp)
        {
            PlugIn.LoadPlugIn(rhp, out _);
        }
    }
}
