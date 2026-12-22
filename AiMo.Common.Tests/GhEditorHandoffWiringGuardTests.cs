// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using AiMo.TestSupport;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// GH 电池 → 编辑器的脚本交接**接线**守卫。
    ///
    /// 2026-09 的重构把 `ScriptSource` 对 WPF 全局的反向依赖改成显式入参 —— 方向是对的,
    /// 但**唯一的调用点没跟着传值**。结果:`AiMoProgram.ScriptFileFromGH` 只被赋值、无人读取,
    /// 读交接包的分支永远进不去,每次双击电池都开出一段随机示例。
    /// 整个过程**没有一条测试变红**:类型对得上、编译得过、可选参数有默认值。
    ///
    /// 这两条守卫钉的就是那种失败形状 —— 不是"函数行为对不对",而是"两端到底接上没有"。
    /// </summary>
    public class GhEditorHandoffWiringGuardTests
    {
        static IEnumerable<(string Path, string Text)> EditorSources() =>
            RepoLayout.ProductionSources(RepoProject.Editor)
                .Select(path => (path, File.ReadAllText(path)));

        static string Relative(string path) =>
            path.Substring(RepoLayout.Root.Length).TrimStart(Path.DirectorySeparatorChar);

        /// <summary>
        /// 宿主交接过来的脚本包路径 SHALL 真正被读。
        ///
        /// 「只写不读的属性」是这次回归的**唯一**可见痕迹,而 C# 编译器对公开属性不给任何提示。
        /// 判据:除声明与构造函数里的赋值之外,`AiMo.Editor/` 下至少还要有一处引用。
        /// </summary>
        [Fact]
        public void HandoffPathIsActuallyRead()
        {
            var references = new List<string>();
            foreach ((string path, string text) in EditorSources())
            {
                foreach (string line in text.Split('\n'))
                {
                    string trimmed = line.Trim();
                    if (!trimmed.Contains("ScriptFileFromGH")) continue;
                    if (trimmed.StartsWith("//")) continue;                       // 注释不算接线
                    if (trimmed.StartsWith("public string ScriptFileFromGH")) continue; // 声明
                    if (Regex.IsMatch(trimmed, @"^ScriptFileFromGH\s*=")) continue;     // 构造函数赋值
                    references.Add($"{Relative(path)}: {trimmed}");
                }
            }

            Assert.True(references.Count > 0,
                "AiMoProgram.ScriptFileFromGH is assigned but never read: the script a GH component hands over "
                + "would be silently ignored and the editor would open a random example instead. "
                + "Wire it into GhEditorStartup.Resolve at the window-opening path.");
        }

        /// <summary>
        /// 去掉行注释,免得守卫被讲述这段历史的注释自己绊倒。
        /// </summary>
        static string StripLineComments(string text) =>
            string.Join("\n", text.Split('\n').Select(line =>
            {
                string trimmed = line.TrimStart();
                return trimmed.StartsWith("//") ? "" : line;
            }));

        /// <summary>
        /// 编辑器 SHALL NOT 用会静默丢掉交接路径的那个 `ScriptSource` 重载建窗口。
        ///
        /// `new ScriptSource(mode, refs, emptyScript: false)` 的第四参 `ghPassedFilePath` 有默认值 `""`,
        /// 漏传它编译照样过,而 GH lane 会当场退化成随机示例 —— 这正是 2026-09 那次回归的形状。
        ///
        /// 判据只认三种第三实参:字面量 `true`(明确要空脚本,与交接无关)、
        /// `GhEditorStartupPlan.…`(就地给出计划)、或名为 `startup` 的计划变量。
        /// **这是命名约定而非类型检查** —— 文本守卫分不出 `startup`(计划)与 `emptyScripts`(bool),
        /// 所以把可接受的写法收敛成一个短名单,新写法要么进名单要么改名。
        /// </summary>
        [Fact]
        public void EditorDoesNotConstructScriptSourceWithoutAHandoffDecision()
        {
            var offenders = new List<string>();
            Regex construction = new Regex(
                @"new\s+ScriptSource\s*\(\s*(?<args>[^()]*(?:\([^()]*\)[^()]*)*)\)");

            foreach ((string path, string text) in EditorSources())
            {
                foreach (Match match in construction.Matches(StripLineComments(text)))
                {
                    string[] args = SplitTopLevel(match.Groups["args"].Value);
                    if (args.Length < 3) continue;
                    string third = args[2].Trim();
                    bool acceptable =
                        third == "true"
                        || third.Contains("GhEditorStartupPlan")
                        || third == "startup";
                    if (!acceptable)
                    {
                        offenders.Add($"{Relative(path)}: new ScriptSource(…, {third})");
                    }
                }
            }

            Assert.True(offenders.Count == 0,
                "AiMo.Editor constructs ScriptSource without deciding what to open; the GH handoff path is "
                + "dropped by the default parameter. Pass a GhEditorStartupPlan instead:"
                + Environment.NewLine + string.Join(Environment.NewLine, offenders));
        }

        /// <summary>按顶层逗号切实参,不被嵌套括号里的逗号骗到。</summary>
        static string[] SplitTopLevel(string args)
        {
            var parts = new List<string>();
            int depth = 0;
            int start = 0;
            for (int i = 0; i < args.Length; i++)
            {
                char c = args[i];
                if (c == '(' || c == '[') depth++;
                else if (c == ')' || c == ']') depth--;
                else if (c == ',' && depth == 0)
                {
                    parts.Add(args.Substring(start, i - start));
                    start = i + 1;
                }
            }
            if (start < args.Length) parts.Add(args.Substring(start));
            return parts.ToArray();
        }
    }
}
