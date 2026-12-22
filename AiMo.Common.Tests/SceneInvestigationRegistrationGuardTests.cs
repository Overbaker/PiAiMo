// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Text.RegularExpressions;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// <c>investigate_scene</c> 的注册面守卫。
    ///
    /// 两件事必须钉死,因为它们都能**静默**失效:
    ///
    /// 一是**注册调用点里的名字与版本必须是字符串字面量**。parity 守卫
    /// (<see cref="RhinoMcpParityTests"/>)扫的是正则 <c>Add&lt;…&gt;("name", "version"</c>,
    /// 把版本写成常量,这条算子在它眼里根本不存在 —— 于是目录能长出一条上游没有、
    /// 也没人登记理由的能力,而全部 parity 断言照常全绿。
    ///
    /// 二是**回执公布的版本必须等于注册的版本**。调查证据要被后续派发引用,
    /// 版本对不上时,轨迹里会出现"按 1.0.0 的口径解释 1.1.0 的结果"这种无法察觉的错配。
    ///
    /// 这两条都只是源码形状,守不了运行期行为 —— 后者按 WEB-TEST-POLICY 走真实 Web 场景。
    /// </summary>
    public class SceneInvestigationRegistrationGuardTests
    {
        const string SourceFile = "Operations/SceneInvestigationOperations.cs";

        [Fact]
        public void TheOperationIsRegisteredWithLiteralNameAndVersion()
        {
            Match registration = Regex.Match(
                Read(), @"Add<[^>]+>\(\s*""investigate_scene""\s*,\s*""(?<version>[^""]+)""");

            Assert.True(registration.Success,
                "investigate_scene 的注册调用点不是字面量形式；parity 守卫的正则看不见它，"
                + "目录会悄悄多出一条没人登记理由的能力");
            // 1.1.0 since host-integration 9.1: the nested query_objects parameters became optional.
            Assert.Equal("1.1.0", registration.Groups["version"].Value);
        }

        [Fact]
        public void ThePublishedVersionMatchesTheRegisteredVersion()
        {
            string source = Read();

            string registered = Regex.Match(
                source, @"Add<[^>]+>\(\s*""investigate_scene""\s*,\s*""(?<version>[^""]+)""").Groups["version"].Value;
            string published = Regex.Match(
                source, @"public const string Version = ""(?<version>[^""]+)""").Groups["version"].Value;

            Assert.False(string.IsNullOrEmpty(published), "找不到公布版本常量 Version");
            Assert.Equal(registered, published);
        }

        /// <summary>
        /// 只读算子的**注册声明**必须是 ReadOnly。Mutability 在分派层闸的是快照与 undo,
        /// 写错方向的那一条不会报错,只会让一次只读调查平白占住用户文档的 undo 栈。
        /// </summary>
        [Fact]
        public void TheOperationIsDeclaredReadOnly()
        {
            Assert.Matches(
                new Regex(@"""investigate_scene""\s*,\s*""[^""]+""\s*,\s*OperationMutability\.ReadOnly"),
                Read());
        }

        static string Read()
        {
            string path = Path.Combine(
                RepoLayout.DirectoryOf(RepoProject.Rhino),
                SourceFile.Replace('/', Path.DirectorySeparatorChar));
            Assert.True(File.Exists(path), $"缺少 {path}");
            return File.ReadAllText(path);
        }
    }
}
