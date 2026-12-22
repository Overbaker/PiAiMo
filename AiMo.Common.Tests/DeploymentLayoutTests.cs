// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using AiMo.Common.Paths;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 分发布局的守卫（编辑器 ↔ 插件，双向）。
    ///
    /// **这条路径此前零测试覆盖,那正是它能活到今天的原因**:2026-08 的双产物改造把
    /// `.rhp`/`.gha` 移进 TFM 子目录、`lib/` 留在父目录,两个宿主的路径解析都没跟着改;
    /// M5 改名又只改到其中一处。1064 个测试全绿、两代真机验收通过,而两条编辑器入口都打不开。
    ///
    /// 前置检查脚本查的是**对的**位置(`&lt;根&gt;/lib/AiMo.Editor.exe`),运行时查的是错的 ——
    /// 于是「装好了」与「用不了」同时成立,没有任何信号。
    /// </summary>
    public class DeploymentLayoutTests : IDisposable
    {
        readonly string root;

        public DeploymentLayoutTests()
        {
            root = Path.Combine(Path.GetTempPath(), "aimo-deployment-layout-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
        }

        public void Dispose()
        {
            try { Directory.Delete(root, recursive: true); } catch (IOException) { }
        }

        string PlaceEditor(params string[] relativeDirectory)
        {
            string directory = Path.Combine(root, Path.Combine(relativeDirectory));
            Directory.CreateDirectory(directory);
            string file = Path.Combine(directory, DeploymentLayout.EditorExecutableName);
            File.WriteAllText(file, "");
            return file;
        }

        string MakeDirectory(params string[] relativeDirectory)
        {
            string directory = Path.Combine(root, Path.Combine(relativeDirectory));
            Directory.CreateDirectory(directory);
            return directory;
        }

        /// <summary>M3 起的真实布局:插件在 TFM 子目录,编辑器在其**父目录**的 lib 下。</summary>
        [Theory]
        [InlineData("net8")]
        [InlineData("net48")]
        public void FindsEditorOneLevelUp(string tfmDirectory)
        {
            string expected = PlaceEditor("lib");
            string pluginDirectory = MakeDirectory(tfmDirectory);

            Assert.Equal(expected, DeploymentLayout.LocateEditor(pluginDirectory));
        }

        /// <summary>M3 之前的布局(以及手工平铺部署):插件与 lib 同级。两种都要支持。</summary>
        [Fact]
        public void FindsEditorBesidePlugin()
        {
            string expected = PlaceEditor("lib");

            Assert.Equal(expected, DeploymentLayout.LocateEditor(root));
        }

        /// <summary>
        /// **超过一级 SHALL NOT 命中。** 真实布局只有同级与父级两种;
        /// 再往上找会在本包编辑器缺失时命中上层残留的另一份,
        /// 于是拉起版本不符的编辑器,并把「这份分发包坏了」伪装成「装好了」。
        /// </summary>
        [Theory]
        [InlineData("net8", "sub")]
        [InlineData("a", "b", "c")]
        public void DoesNotSearchBeyondOneLevel(params string[] nested)
        {
            PlaceEditor("lib");
            string pluginDirectory = MakeDirectory(nested);

            Assert.Equal("", DeploymentLayout.LocateEditor(pluginDirectory));
        }

        /// <summary>找不到时返回空串。抛出去就是抛穿 Rhino 的命令框架 / GH 的组件菜单。</summary>
        [Fact]
        public void ReturnsEmptyWhenEditorMissing()
        {
            Assert.Equal("", DeploymentLayout.LocateEditor(MakeDirectory("net8")));
        }

        /// <summary>
        /// 空串是**可达输入** —— GH 库表里查不到本插件时,调用方拿到的就是空串。
        /// 先前它一路走到 <c>Path.GetDirectoryName("")</c>:net8 返回 null 后由 Path.Combine
        /// 抛 ArgumentNullException,net48 则直接抛 ArgumentException —— 同一份源码两种炸法。
        /// ⚠️ 本测试工程只跑 net8,**net48 那一半靠代码里的早退保证,不由这里覆盖**。
        /// </summary>
        [Theory]
        [InlineData("")]
        [InlineData("   ")]
        [InlineData(null)]
        public void BlankInputReturnsEmptyWithoutThrowing(string input)
        {
            Assert.Equal("", DeploymentLayout.LocateEditor(input));
            Assert.Equal("", DeploymentLayout.LocateEditorFromPluginFile(input));
        }

        /// <summary>宿主手里常是 .rhp / .gha 的全路径而不是目录。</summary>
        [Fact]
        public void LocatesFromPluginFilePath()
        {
            string expected = PlaceEditor("lib");
            string pluginDirectory = MakeDirectory("net8");
            string pluginFile = Path.Combine(pluginDirectory, "AiMo.Rhino.rhp");
            File.WriteAllText(pluginFile, "");

            Assert.Equal(expected, DeploymentLayout.LocateEditorFromPluginFile(pluginFile));
        }

        /// <summary>
        /// **同源守卫**:运行时解析的形状必须与部署脚本校验的那份清单一致。
        ///
        /// 这两处先前各说各话 —— 脚本查 `AiMoOutput/lib/AiMo.Editor.exe`(对的),
        /// 代码查 `AiMoOutput/net8/lib/AiMoWindows.Wpf.exe`(层级与文件名都错),
        /// 而没有任何东西把它们绑在一起。改任一边都应当让这条红。
        /// </summary>
        [Fact]
        public void DeployScriptChecksTheSameEditorPath()
        {
            string script = Path.Combine(RepositoryRoot(), "scripts", "build-windows-payload.sh");
            Assert.True(File.Exists(script), $"部署脚本不在预期位置: {script}");

            string text = File.ReadAllText(script);
            Assert.Contains("lib/" + DeploymentLayout.EditorExecutableName, text);
        }


        string PlacePlugin(params string[] relativeDirectory)
        {
            string directory = Path.Combine(root, Path.Combine(relativeDirectory));
            Directory.CreateDirectory(directory);
            string file = Path.Combine(directory, DeploymentLayout.RhinoPluginFileName);
            File.WriteAllText(file, "");
            return file;
        }

        /// <summary>
        /// **反向**：编辑器在 <c>&lt;根&gt;/lib/</c>，插件在 <c>&lt;根&gt;/net8/</c>。
        /// 这一向此前完全没有覆盖 —— 而它和「宿主找编辑器」是同一次布局变更打断的，
        /// 只因它仅在无宿主的只读模式下可达，所以一直没人撞到。
        /// </summary>
        [Fact]
        public void LocatesPluginInTfmDirectory()
        {
            string expected = PlacePlugin("net8");
            string editorDirectory = MakeDirectory("lib");

            Assert.Equal(expected, DeploymentLayout.LocateRhinoPlugin(editorDirectory));
        }

        /// <summary>旧布局 / 平铺部署：插件就在分发根下。</summary>
        [Fact]
        public void LocatesPluginAtRoot()
        {
            string expected = PlacePlugin();
            string editorDirectory = MakeDirectory("lib");

            Assert.Equal(expected, DeploymentLayout.LocateRhinoPlugin(editorDirectory));
        }

        /// <summary>两代产物并存时优先 net8 —— 编辑器自己是 net8，只读模式没有宿主可问。</summary>
        [Fact]
        public void PrefersNet8WhenBothTfmsPresent()
        {
            string net8 = PlacePlugin("net8");
            PlacePlugin("net48");
            string editorDirectory = MakeDirectory("lib");

            Assert.Equal(net8, DeploymentLayout.LocateRhinoPlugin(editorDirectory));
        }

        /// <summary>找不到插件时同样返回空串，不抛。</summary>
        [Theory]
        [InlineData("")]
        [InlineData(null)]
        public void LocatePluginBlankInputReturnsEmpty(string input)
        {
            Assert.Equal("", DeploymentLayout.LocateRhinoPlugin(input));
        }

        [Fact]
        public void ReturnsEmptyWhenPluginMissing()
        {
            Assert.Equal("", DeploymentLayout.LocateRhinoPlugin(MakeDirectory("lib")));
        }

        static string RepositoryRoot()
        {
            var directory = new DirectoryInfo(AppContext.BaseDirectory);
            while (directory != null && !File.Exists(Path.Combine(directory.FullName, "AiMo.sln")))
            {
                directory = directory.Parent;
            }
            Assert.NotNull(directory);
            return directory.FullName;
        }
    }
}
