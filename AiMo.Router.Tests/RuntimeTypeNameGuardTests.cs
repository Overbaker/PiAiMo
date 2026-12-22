// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using Xunit;

namespace AiMo.Router.Tests
{
    /// <summary>
    /// 守一整类「编译通过、运行期永不成立」的比较:拿 <c>global::</c> 开头的字符串去比
    /// 运行期类型名。
    ///
    /// <c>global::</c> 是 C# **源码级**的命名空间限定符,<c>Type.FullName</c> / <c>Type.Name</c>
    /// 里从来没有它。写成 <c>case "global::Rhino.Geometry.Polyline"</c> 的分支因此永不可达 ——
    /// 而它读起来完全正常,编译器不会警告,输入落到 default 分支后**静默**取不到值。
    ///
    /// 实际发生过:<c>GHInstance_DataAccess</c> 的 Polyline / BoundingBox 两个分支从写下来
    /// 就没执行过。它没被任何测试抓到,因为那条路径的调用方是**仓外的用户脚本**。
    /// 这条守卫是那类缺陷在本仓唯一的静态出口。
    /// </summary>
    public class RuntimeTypeNameGuardTests
    {
        static string RepoRoot()
        {
            var directory = new DirectoryInfo(AppContext.BaseDirectory);
            while (directory != null && !File.Exists(Path.Combine(directory.FullName, "AiMo.sln")))
            {
                directory = directory.Parent;
            }
            Assert.NotNull(directory);
            return directory!.FullName;
        }

        /// <summary>本守卫自身:它的正则与错误文案里必然带着要禁的那个串。</summary>
        const string SelfFileName = "RuntimeTypeNameGuardTests.cs";

        static IEnumerable<string> SourceFiles(string root) => Directory
            .EnumerateFiles(root, "*.cs", SearchOption.AllDirectories)
            .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}"))
            .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}"))
            .Where(path => Path.GetFileName(path) != SelfFileName)
            .OrderBy(path => path, StringComparer.Ordinal);

        /// <summary>
        /// 只看**同时**满足两点的行:字符串字面量里有 <c>global::</c>,且这一行在做类型名比较
        /// (出现 <c>FullName</c> / <c>typeof</c> / <c>GetType</c> / <c>case</c>)。
        ///
        /// 两个条件缺一不可。只看前者会误伤代码生成模板与诊断文本;
        /// 只看后者则抓不到任何东西。代码里合法的 <c>global::</c> 限定符不在字符串里,
        /// 天然不受影响 —— 那种用法很常见(<c>global::Grasshopper.Instances</c>),
        /// 因为 <c>AiMo.Rhino</c> 这个命名空间会遮蔽 RhinoCommon 的 <c>Rhino</c>。
        ///
        /// 这是行级近似,不是 Roslyn 级的语义分析:它守的是一个具体的、已经发生过的错误形状,
        /// 不追求完备。
        /// </summary>
        static readonly Regex GlobalInsideStringLiteral = new Regex("\"[^\"\\n]*global::", RegexOptions.Compiled);

        static readonly Regex TypeNameComparisonContext =
            new Regex(@"\b(FullName|typeof|GetType|case)\b", RegexOptions.Compiled);

        [Fact]
        public void NoSourceComparesAgainstGlobalQualifiedTypeName()
        {
            string root = RepoRoot();
            var offenders = new List<string>();

            foreach (string path in SourceFiles(root))
            {
                string[] lines = File.ReadAllLines(path);
                for (int i = 0; i < lines.Length; i++)
                {
                    string line = lines[i];
                    // 注释里可以照抄那个错误写法（本守卫与被修文件的注释都这么做）。
                    string code = StripLineComment(line);
                    if (GlobalInsideStringLiteral.IsMatch(code) && TypeNameComparisonContext.IsMatch(code))
                    {
                        offenders.Add($"{Path.GetRelativePath(root, path).Replace('\\', '/')}:{i + 1}: {line.Trim()}");
                    }
                }
            }

            Assert.True(offenders.Count == 0,
                "类型名比较里出现 `global::` 字面量 —— 运行期类型名不含它,该分支永不成立:\n"
                + string.Join("\n", offenders));
        }

        static string StripLineComment(string line)
        {
            int comment = line.IndexOf("//", StringComparison.Ordinal);
            return comment < 0 ? line : line.Substring(0, comment);
        }
    }
}
