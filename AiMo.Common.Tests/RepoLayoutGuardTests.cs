// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 守卫测试自身不得写死工程目录名。
    ///
    /// 存在的理由是一次实测:仅"工程改名"这一个动作,就会让 9 个源码扫描型守卫**同时变红** ——
    /// 而它们读的是文件路径,不是行为,于是变红时无从区分「守卫该改」与「代码改错了」。
    /// 改名期间那恰恰是唯一的判别能力,所以路径必须集中到 <see cref="RepoLayout"/> 一张表。
    ///
    /// **只拦路径形的字面量**:命名空间字符串(如公开 API 基线里的 133 条类型全名)不在此列 ——
    /// 它们描述的是类型身份,不是磁盘位置,改根命名空间时本来就该整体重录。
    /// </summary>
    public class RepoLayoutGuardTests
    {
        /// <summary>
        /// 允许保留物理名的位置,**每条都要有理由**。清单只可缩短:
        /// 新增任何一条都意味着又有一处会在改名时静默失效。
        /// </summary>
        static readonly (string File, string Reason)[] Exemptions =
        {
            ("PublicApiBaselineTests.cs", "公开 API 基线记的是类型全名,不是路径;改根命名空间时整体重录"),
            ("CanvasContractGuardTests.cs", "按命名空间反射筛类型"),
            ("ManifestAcceptanceTests.cs", "按命名空间反射筛类型"),
            ("GhAssetManifestBuilderTests.cs", "断言的是 .gh 归档里记录的库名,是样本数据不是工程路径"),
            ("RepoLayoutGuardTests.cs", "本守卫自身要写出被禁的形状"),
        };

        static readonly Regex PathShaped = new Regex(
            @"""(AiMo\.Rhino|AiMo\.Grasshopper|AiMo\.Launcher|AiMo\.Setup|AiMo\.Compile(\.Tests)?|AiMo\.Editor"
            + @"|AiMo\.Common(\.Tests)?|AiMo\.Core|AiMo\.Canvas|AiMo\.Operations|AiMo\.Host\.Runtime"
            + @"|AiMo\.Router(\.Core|\.Dispatch|\.NamedPipes|\.Tests)?"
            + @"|AiMo\.GhArchive(\.Tests)?|AiMo\.Concurrency\.Tests|AiMoOutput)"
            + @"(/|\\\\|""\s*,\s*""|\.csproj|\.dll)",
            RegexOptions.Compiled);

        public static IEnumerable<object[]> TestProjects()
        {
            yield return new object[] { RepoProject.ContractsTests };
            yield return new object[] { RepoProject.ConcurrencyTests };
            yield return new object[] { RepoProject.GhArchiveTests };
            yield return new object[] { RepoProject.RouterTests };
            yield return new object[] { RepoProject.RuntimeTests };
        }

        [Theory]
        [MemberData(nameof(TestProjects))]
        public void NoGuardHardCodesAProjectDirectory(RepoProject project)
        {
            var offenders = new List<string>();

            foreach (string path in RepoLayout.ProductionSources(project))
            {
                string fileName = Path.GetFileName(path);
                if (Exemptions.Any(e => string.Equals(e.File, fileName, StringComparison.Ordinal))) continue;

                string[] lines = File.ReadAllLines(path);
                for (int i = 0; i < lines.Length; i++)
                {
                    if (PathShaped.IsMatch(lines[i]))
                    {
                        offenders.Add($"{Path.GetRelativePath(RepoLayout.Root, path)}:{i + 1} → {lines[i].Trim()}");
                    }
                }
            }

            Assert.True(offenders.Count == 0,
                "守卫写死了工程目录名,改名时它们会一起变红而无法区分对错。改用 RepoLayout："
                + Environment.NewLine + string.Join(Environment.NewLine, offenders));
        }

        /// <summary>映射表必须覆盖 sln 里的每一个工程,否则"逻辑名"就有盲区。</summary>
        [Fact]
        public void EveryProjectInTheSolutionHasALayoutEntry()
        {
            string[] solution = File.ReadAllLines(Path.Combine(RepoLayout.Root, "AiMo.sln"));
            var declared = new HashSet<string>(
                Enum.GetValues(typeof(RepoProject)).Cast<RepoProject>()
                    .Select(RepoLayout.DirectoryName),
                StringComparer.Ordinal);

            var missing = new List<string>();
            foreach (string line in solution.Where(x => x.StartsWith("Project(", StringComparison.Ordinal)))
            {
                Match match = Regex.Match(line, @"=\s*""([^""]+)""\s*,\s*""([^""]+\.csproj)""");
                if (!match.Success) continue;

                string directory = match.Groups[2].Value.Replace('\\', '/').Split('/')[0];
                if (!declared.Contains(directory)) missing.Add(directory);
            }

            Assert.True(missing.Count == 0,
                "这些工程不在 RepoLayout 的映射表里,改名时会被漏掉: " + string.Join(", ", missing.Distinct()));
        }
    }
}
