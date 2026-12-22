// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Text;
using Newtonsoft.Json;
using AiMo.Common.Transport;

namespace AiMo.Common.Grasshopper
{
    /// <summary>
    /// <see cref="GhScriptPackage"/> 的读写(取代 GHScriptIO)。采用 JSON 载体,天然安全承载多行脚本段
    /// (旧 section 行格式对含换行的代码段会静默损坏)。同时提供 GH 缓存文件的路径助手。
    /// </summary>
    public static class GhScriptPackageIO
    {
        const string ScriptExtension = ".GHScriptSource";

        public static string GhFolder { get; } = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData),
            "AimoRhino", "Debug", "GH");

        public static string GetFileNameFromPipeName(string pipeName)
        {
            if (!Directory.Exists(GhFolder))
            {
                Directory.CreateDirectory(GhFolder);
            }
            return Path.Combine(GhFolder, pipeName + ScriptExtension);
        }

        public static string GetSameScriptPath(string dllPath)
        {
            return Path.ChangeExtension(dllPath, ScriptExtension);
        }

        public static string ToText(GhScriptPackage package)
        {
            if (package == null) throw new ArgumentNullException(nameof(package));
            return JsonConvert.SerializeObject(package, ControlJson.IndentedSettings);
        }

        public static bool TryParse(string text, out GhScriptPackage package)
        {
            package = new GhScriptPackage();
            if (string.IsNullOrWhiteSpace(text))
            {
                return false;
            }
            try
            {
                GhScriptPackage? parsed = JsonConvert.DeserializeObject<GhScriptPackage>(text, ControlJson.Settings);
                if (parsed == null || !IsWellFormed(parsed))
                {
                    return false;
                }
                package = parsed;
                return true;
            }
            catch (JsonException)
            {
                return false;
            }
        }

        /// <summary>
        /// 显式拒绝 null 形状。JSON 写得出 <c>"Usings": null</c> 与 <c>"Parameters": [null]</c>,而被它取代的
        /// section 行格式 + 值类型参数根本表达不出 null;不在解析边界拦住,空值会一路穿到消费端(如 ParamAnalyzer
        /// 解引用 MethodName)才炸。畸形即明确失败,不做静默补空。
        /// </summary>
        static bool IsWellFormed(GhScriptPackage package)
        {
            if (package.DisplayLabel == null || package.Parameters == null)
            {
                return false;
            }
            foreach (string[] section in new[]
            {
                package.Usings, package.Mains, package.Functions, package.Classes, package.ExternalReferences,
            })
            {
                if (section == null || Array.IndexOf(section, null) >= 0)
                {
                    return false;
                }
            }
            foreach (GhParameterDescriptor parameter in package.Parameters)
            {
                if (parameter == null
                    || parameter.MethodName == null
                    || parameter.ParamName == null
                    || parameter.TypeName == null)
                {
                    return false;
                }
            }
            return true;
        }

        public static void Write(string filePath, GhScriptPackage package)
        {
            File.WriteAllText(filePath, ToText(package), new UTF8Encoding(false));
        }

        public static bool TryRead(string filePath, out GhScriptPackage package)
        {
            package = new GhScriptPackage();
            if (!File.Exists(filePath))
            {
                return false;
            }
            return TryParse(File.ReadAllText(filePath, Encoding.UTF8), out package);
        }
    }
}
