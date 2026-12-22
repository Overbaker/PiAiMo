// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Linq;
using Xunit;
using AiMo.Compile.CodeScripts;
using AiMo.Compile;
using AiMo.Compile.Localization;
using AiMo.Compile.Mode;
using AiMo.Compile.Scripts;

namespace AiMo.Compile.Tests
{
    /// <summary>
    /// 语言必须随请求走(块 B 2.15/2.16)。
    ///
    /// 只读模板块**会被编译进产物**,而它先前由一个可被 UI 随时切换的进程全局决定。
    /// 常驻进程里这有两个后果:并发的英文与中文请求无法各得其所;UI 切一次语言会改变
    /// 另一次正在进行的编译。同时编辑器「切语言即时生效」的既有行为不能丢。
    /// </summary>
    public class ScriptSourceLanguageTests
    {
        const string RhinoCode = """
using AiMoCore;

public class Script_Instance : CSharpScriptInstance
{
    public override ScriptReturnValue Main()
    {
        Print("language template probe");
        return true;
    }
}
""";

        static string TemplateOf(bool langInCN)
        {
            ICompilerScript script = SkillCodeParser.Parse(
                RhinoCode, ScriptComplileMode.RhinoScript, "", "", "", langInCN);
            return string.Join("\n", script.GetCodeForCompiler().SelectMany(unit => unit.Content));
        }

        [Fact]
        public void ExplicitLanguage_DecidesTemplates_AndTheTwoDiffer()
        {
            string chinese = TemplateOf(true);
            string english = TemplateOf(false);

            Assert.NotEqual(chinese, english);
        }

        /// <summary>显式语言不受进程全局影响 —— 这正是 Router 依赖的那条保证。</summary>
        [Fact]
        public void ExplicitLanguage_IgnoresTheProcessGlobal()
        {
            bool original = Local.RunningInChinese;
            try
            {
                string beforeSwap = TemplateOf(false);
                Local.SwapLanguage();
                string afterSwap = TemplateOf(false);

                Assert.Equal(beforeSwap, afterSwap);
            }
            finally
            {
                if (Local.RunningInChinese != original) Local.SwapLanguage();
            }
        }

        /// <summary>
        /// **诊断消息**也必须随请求走(块 B 2.17)。
        ///
        /// 模板块随 2.15 修好之后,这一层曾经被漏掉:英文请求能拿到英文模板,却仍然拿到中文错误消息 ——
        /// 因为诊断分散在解析栈的十几处 <c>Local.Get</c> 里,每一处都读的是那个进程全局标志。
        /// 对 agent 而言错误消息就是全部可读信息,拿到看不懂的语言等于什么都没拿到。
        /// </summary>
        [Fact]
        public void DiagnosticsFollowTheRequestLanguage_NotTheProcessGlobal()
        {
            const string namespacedCode = """
namespace Broken;

using AiMoCore;

public class Script_Instance : CSharpScriptInstance
{
    public override ScriptReturnValue Main()
    {
        return true;
    }
}
""";

            string chinese = DiagnosticOf(namespacedCode, langInCN: true);
            string english = DiagnosticOf(namespacedCode, langInCN: false);

            Assert.NotEqual(chinese, english);
            Assert.Contains("Cannot set namespace", english, System.StringComparison.Ordinal);
            Assert.DoesNotContain("Cannot set namespace", chinese, System.StringComparison.Ordinal);
        }

        /// <summary>并发的中英请求各得其所 —— 全局标志下这条不可能成立。</summary>
        [Fact]
        public void DiagnosticLanguage_IsUnaffectedByAProcessWideSwap()
        {
            const string namespacedCode = """
namespace Broken;

using AiMoCore;

public class Script_Instance : CSharpScriptInstance
{
    public override ScriptReturnValue Main()
    {
        return true;
    }
}
""";
            bool original = Local.RunningInChinese;
            try
            {
                string before = DiagnosticOf(namespacedCode, langInCN: false);
                Local.SwapLanguage();
                string after = DiagnosticOf(namespacedCode, langInCN: false);

                Assert.Equal(before, after);
            }
            finally
            {
                if (Local.RunningInChinese != original) Local.SwapLanguage();
            }
        }

        static string DiagnosticOf(string code, bool langInCN)
        {
            var failure = Assert.Throws<System.IO.InvalidDataException>(() =>
                SkillCodeParser.Parse(code, ScriptComplileMode.RhinoScript, "", "", "", langInCN));
            return failure.Message;
        }

        /// <summary>未给定语言时跟随进程语言 —— 编辑器切语言即时生效的既有行为。</summary>
        [Fact]
        public void UnspecifiedLanguage_FollowsTheProcessGlobalLive()
        {
            bool original = Local.RunningInChinese;
            try
            {
                var source = new ScriptSource(ScriptComplileMode.RhinoScript, null, true);
                bool before = source.LangInCN;

                Local.SwapLanguage();

                Assert.Equal(Local.RunningInChinese, source.LangInCN);
                Assert.NotEqual(before, source.LangInCN);
            }
            finally
            {
                if (Local.RunningInChinese != original) Local.SwapLanguage();
            }
        }
    }
}
