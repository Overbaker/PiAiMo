// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// <c>get_display_state</c> / <c>prepare_viewport</c> 的注册面守卫(任务 6.2)。
    ///
    /// 与 <see cref="SceneInvestigationRegistrationGuardTests"/> 同形,盯的是同一类**静默**失效:
    ///
    /// 一是**注册调用点里的名字与版本必须是字符串字面量**。parity 守卫扫的是正则
    /// <c>Add&lt;…&gt;("name", "version"</c>,把版本写成常量,这两条算子在它眼里根本不存在 ——
    /// 目录会悄悄长出上游没有、也没人登记理由的能力,而全部 parity 断言照常全绿。
    ///
    /// 二是**回执公布的版本必须等于注册的版本**。显示状态会被后续截图与视觉评审引用,
    /// 版本对不上时轨迹里会出现「按 1.0.0 的口径解释 1.1.0 的结果」这种无法察觉的错配。
    ///
    /// 三是**两条算子的 Mutability 方向不能反**。反了不会报错,只会让两件事同时出问题:
    /// 只读观测平白占住用户文档的 undo 栈;而受控准备一旦标成只读,Cloud 侧的
    /// <c>changesVisualResult()</c> 就判它「不影响看图」,于是既不失效旧图、也不计显示恢复预算 ——
    /// 正是 design D7 要求分开的那两本账重新合成一本。
    ///
    /// 四是**不得在本组里开任意代码出口**。D7 的立场是:自称「只改相机」的任意代码仍按 unknown 计
    /// 设计修订,只有受控算子才用专属预算。本组里出现脚本执行就等于把那道分界抹掉了。
    ///
    /// 这些都只是源码形状,守不了运行期行为 —— 后者按 WEB-TEST-POLICY 走真实 Web 场景。
    /// </summary>
    public class DisplayControlRegistrationGuardTests
    {
        const string SourceFile = "Operations/DisplayControlOperations.cs";

        [Theory]
        [InlineData("get_display_state", "DisplayStateVersion")]
        [InlineData("prepare_viewport", "PrepareViewportVersion")]
        public void EachOperationIsRegisteredWithLiteralNameAndVersion(string operation, string constant)
        {
            string source = Read();

            Match registration = Regex.Match(
                source, @"Add<[^>]+>\(\s*""" + operation + @"""\s*,\s*""(?<version>[^""]+)""");
            Assert.True(registration.Success,
                $"{operation} 的注册调用点不是字面量形式；parity 守卫的正则看不见它，"
                + "目录会悄悄多出一条没人登记理由的能力");

            string published = Regex.Match(
                source, @"public const string " + constant + @" = ""(?<version>[^""]+)""").Groups["version"].Value;
            Assert.False(string.IsNullOrEmpty(published), $"找不到公布版本常量 {constant}");
            Assert.Equal(published, registration.Groups["version"].Value);
        }

        [Theory]
        [InlineData("get_display_state", "ReadOnly")]
        [InlineData("prepare_viewport", "Mutating")]
        public void EachOperationDeclaresTheIntendedMutability(string operation, string mutability)
        {
            Assert.Matches(
                new Regex(@"""" + operation + @"""\s*,\s*""[^""]+""\s*,\s*OperationMutability\." + mutability),
                Read());
        }

        /// <summary>
        /// 视口枚举必须用 <c>GetViewList(true, true)</c>。
        ///
        /// 🔴 这条钉的是一次**实测**教训(aimo-orchestration-efficiency/CAPTURE-DIAGNOSIS.md,
        /// 2026-09-16 windows-test-host):模型自己写的诊断代码用了 <c>GetViewList(false, false)</c>,
        /// 返回空列表,于是它据此断定「这份文档没有视口」并沿着一条错误假设继续往下走。
        /// 那个空不是事实,是两个 false 把标准视图与布局页都排除掉了。
        /// 参数写成 false 编得过、跑得通、返回空 —— 没有任何东西会报错,所以只能在这里钉住。
        /// </summary>
        [Fact]
        public void ViewportEnumerationAsksForStandardAndPageViews()
        {
            // 注释里**故意**写着那个错误调用(它是这条守卫的由来),所以这里只能扫代码行 ——
            // 连注释一起扫的话,一条正确实现会被自己的说明判红,而被自己误伤过的守卫下次就会被删掉。
            string code = Code();

            Assert.DoesNotContain("GetViewList(false", code.Replace(" ", ""), StringComparison.Ordinal);
            Assert.Contains("includeStandardViews:true,includePageViews:true", code.Replace(" ", ""), StringComparison.Ordinal);

            // 反空转:只留一条 DoesNotContain 的话,把整个枚举删掉它也照样绿。
            // 只数**真正的调用点**(`Views.GetViewList(`):回执里的说明文字也会提到这个方法名,
            // 连它一起数会让一条正确实现随文案变动而变红。
            int callSites = Regex.Matches(code, @"Views\.GetViewList\(").Count;
            Assert.Equal(1, callSites);
        }

        /// <summary>
        /// 本组不得成为第三条任意代码 lane。列的是**执行原语**而不是「代码」两个字 ——
        /// 后者会被注释和 DTO 名字误伤,而误伤过一次的守卫下次就会被人加例外绕开。
        /// </summary>
        [Theory]
        [InlineData("PythonScript")]
        [InlineData("RunScript")]
        [InlineData("ExecuteScript")]
        [InlineData("RhinoApp.RunScript")]
        public void TheGroupOpensNoArbitraryCodeEscapeHatch(string primitive)
        {
            Assert.DoesNotContain(primitive, Code(), StringComparison.Ordinal);
        }

        /// <summary>
        /// 「只影响被指定的视口」必须是**可证伪的证据**,不是一句声明。
        /// 回执里那三个字段(其它视口是否变过、选择集是否变过、活动视图是否被换过)
        /// 是这条算子唯一能被外部核对的部分;删掉任何一个,验收就只剩下相信实现。
        /// </summary>
        [Theory]
        [InlineData("OtherViewportsUnchanged")]
        [InlineData("ChangedOtherViewports")]
        [InlineData("SelectionUnchanged")]
        [InlineData("ActiveViewUnchanged")]
        public void ThePreparationResultKeepsItsFalsifiableEvidence(string field)
        {
            Assert.Contains(field, Read(), StringComparison.Ordinal);
        }

        /// <summary>
        /// 去掉注释后的源码。整行注释与行尾注释都去掉;字符串里出现 <c>//</c> 的行本组没有,
        /// 真出现了也只是让守卫更严,不会让它漏判。
        /// </summary>
        static string Code() => string.Join("\n", Read()
            .Split('\n')
            .Select(line =>
            {
                string trimmed = line.TrimStart();
                if (trimmed.StartsWith("//", StringComparison.Ordinal)) return "";
                int comment = line.IndexOf("//", StringComparison.Ordinal);
                return comment >= 0 ? line.Substring(0, comment) : line;
            }));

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
