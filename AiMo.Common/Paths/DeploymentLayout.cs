// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;

namespace AiMo.Common.Paths
{
    /// <summary>
    /// 分发包的目录布局：谁在哪一层，以及怎么从一头找到另一头。
    ///
    /// **这里是布局知识的唯一来源。** 分三方共用：
    /// · <c>AiMo.Rhino</c> / <c>AiMo.Grasshopper</c> —— 宿主找编辑器（起 <c>AiMo.Editor.exe</c>）
    /// · <c>AiMo.Editor</c> —— 编辑器找插件（只读编译模式下取编译引用集）
    ///
    /// 放 <c>AiMo.Common</c> 而不是 <c>AiMo.Core</c>：需要它的**第三方是编辑器**，
    /// 而编辑器的引用链是 `AiMo.Editor → AiMo.Common`、`AiMo.Editor → AiMo.Compile → AiMo.Common`，
    /// **不含 <c>AiMo.Core</c>**（那是宿主插件专用的共享核）。三方唯一的公共祖先就是这里。
    ///
    /// 这个落点是被真机推翻一次才定下的：先前放在 <c>AiMo.Core</c>，两个外部模型都裁决「正确」——
    /// 但那是因为提问时只说了「两个宿主共享」，漏掉了编辑器自己也要定位插件。
    /// **前提不完整时，多方一致同意不构成正确性证据。**
    ///
    /// 布局（M3 双产物起）：
    /// <code>
    /// &lt;根&gt;/
    ///   AiMo.Launcher.exe
    ///   lib/          AiMo.Editor.exe、AiMo.Router.exe、进程外件
    ///   net48/        AiMo.Rhino.rhp、AiMo.Grasshopper.gha（Rhino 7）
    ///   net8/         同上（Rhino 8）
    /// </code>
    /// 插件在 TFM 子目录、编辑器在其**父目录**的 <c>lib/</c> —— 这条相对关系两个方向都要用。
    /// 2026-08 那次改布局时两个方向**同时断了**，而它们分别只在各自的路径上可达，
    /// 于是先修好的那一向把另一向遮住了。
    /// </summary>
    public static class DeploymentLayout
    {
        /// <summary>交互式编辑器的可执行文件名。改名时只有这一处。</summary>
        public const string EditorExecutableName = "AiMo.Editor.exe";

        /// <summary>Rhino 插件的文件名。</summary>
        public const string RhinoPluginFileName = "AiMo.Rhino.rhp";

        /// <summary>进程外件所在的子目录名。</summary>
        const string LibDirectoryName = "lib";

        /// <summary>
        /// 按 TFM 分的插件子目录，**顺序即优先级**。
        ///
        /// 编辑器是 net8，故只读模式优先取 net8 那份 —— 它决定的只是编译引用集；
        /// 真要在哪一代宿主里跑，由那次握手的 <c>HostAssemblyPaths</c> 决定
        /// （有宿主时根本走不到这里）。
        /// </summary>
        static readonly string[] TfmDirectories = { "net8", "net48" };

        /// <summary>
        /// 向上搜索的层数上限。
        ///
        /// **一级，不是两级。** 真实布局只有两种，恰好对应第 0 级与第 1 级：
        /// 插件与 <c>lib</c> 同级（旧布局 / 平铺部署）、插件在 TFM 子目录而 <c>lib</c> 在其父目录。
        ///
        /// 多搜一级不是「更宽容」，是**有害**：本包的编辑器缺失时，它会命中工作区或上层安装
        /// 残留的另一份，于是拉起版本不符的编辑器，同时把「这份分发包坏了」伪装成「装好了」。
        /// 宁可明确失败。
        /// </summary>
        const int MaxParentLevels = 1;

        /// <summary>
        /// 从插件所在目录找编辑器。**找不到返回空串，不抛** ——
        /// 调用方在 Rhino 命令 / GH 组件菜单里，异常逃出去就是抛穿宿主的命令框架。
        ///
        /// 传相对路径时按**宿主进程的当前工作目录**解析，结果因此会随 CWD 变化；
        /// 两个生产调用方给的都是程序集/插件的绝对路径。
        /// 也不解析符号链接：<c>DirectoryInfo.Parent</c> 走的是链接所在位置的上级，
        /// 不是链接目标的上级。当前部署是整目录拷贝，未见该形态。
        /// </summary>
        public static string LocateEditor(string pluginDirectory)
        {
            DirectoryInfo directory = SafeDirectory(pluginDirectory);
            if (directory == null) return "";

            try
            {
                for (int level = 0; level <= MaxParentLevels && directory != null; level++)
                {
                    string candidate = Path.Combine(directory.FullName, LibDirectoryName, EditorExecutableName);
                    if (File.Exists(candidate)) return Path.GetFullPath(candidate);
                    directory = directory.Parent;
                }
            }
            catch (Exception)
            {
                // File.Exists 已经过了，GetFullPath / Parent 仍可能因路径过长或权限抛。
                // 本函数对调用方的承诺是「要么给路径，要么给空串」，不含第三种。
                return "";
            }
            return "";
        }

        /// <summary>从一个**已知在插件目录里的文件**（<c>.rhp</c> / <c>.gha</c> 全路径）找编辑器。</summary>
        public static string LocateEditorFromPluginFile(string pluginFilePath)
        {
            if (string.IsNullOrWhiteSpace(pluginFilePath)) return "";
            try
            {
                return LocateEditor(Path.GetDirectoryName(Path.GetFullPath(pluginFilePath)));
            }
            catch (Exception)
            {
                return "";
            }
        }

        /// <summary>
        /// **反向**：从编辑器所在目录（<c>&lt;根&gt;/lib/</c>）找 Rhino 插件。
        ///
        /// 先看分发根本身（旧布局 / 平铺部署），再按 <see cref="TfmDirectories"/> 的顺序看 TFM 子目录。
        /// 找不到返回空串 —— 与 <see cref="LocateEditor"/> 同一条承诺。
        /// </summary>
        public static string LocateRhinoPlugin(string editorDirectory)
        {
            DirectoryInfo directory = SafeDirectory(editorDirectory);
            if (directory == null) return "";

            try
            {
                DirectoryInfo root = directory.Parent ?? directory;
                string beside = Path.Combine(root.FullName, RhinoPluginFileName);
                if (File.Exists(beside)) return Path.GetFullPath(beside);

                foreach (string tfm in TfmDirectories)
                {
                    string candidate = Path.Combine(root.FullName, tfm, RhinoPluginFileName);
                    if (File.Exists(candidate)) return Path.GetFullPath(candidate);
                }
            }
            catch (Exception)
            {
                return "";
            }
            return "";
        }

        /// <summary>空串 / 非法路径一律回 null —— 两个 TFM 上 <c>Path</c> 的抛法还不一样。</summary>
        static DirectoryInfo SafeDirectory(string path)
        {
            if (string.IsNullOrWhiteSpace(path))
            {
                // 传空是可达的：GH 库表里查不到本插件时，调用方拿到的就是空串。
                // 在这里吸收掉 —— 否则 net48 的 Path.GetDirectoryName("") 抛 ArgumentException、
                // net8 返回 null 后由 Path.Combine 抛 ArgumentNullException，同一份源码两种炸法。
                return null;
            }
            try
            {
                return new DirectoryInfo(path);
            }
            catch (Exception)
            {
                return null;
            }
        }
    }
}
