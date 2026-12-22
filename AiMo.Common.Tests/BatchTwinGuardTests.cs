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
    /// **单/批双胞胎不再繁殖**（本轮 5.5）。
    ///
    /// 采样发现（E5）：77 条算子里真冗余只有两对单/批孪生，而它们会随算子数量**线性增长** ——
    /// 每加一条 mutating 算子，就多一次「要不要也给它一个批量版」的诱惑。
    /// `Sequence` 落地之后那个诱惑没有依据了：一次调用跑 N 步、共用一把目标锁、一次准入，
    /// 正是批量版本想要的东西，而且不必给每条算子各配一个孪生。
    ///
    /// 这条守卫**冻结现有两对、不允许新增**。它不删既有的那两对 —— 删算子是破坏性变更，
    /// 属于另一个 change；这里只挡住增量。
    ///
    /// ⚠ 判据是**名字形状**（`x` 与 `xs` 同时注册），不是语义。
    /// 它挡不住一个叫 `create_many_objects` 的孪生 —— 但那种命名本来就会在评审里被看见，
    /// 而 `x`/`xs` 这一对恰恰是顺手加下去、没人会多看一眼的那种。
    /// </summary>
    public class BatchTwinGuardTests
    {
        /// <summary>
        /// 已知的两对。**只增不减地冻结** —— 有人删掉一对，这里也要跟着改，
        /// 那正是"删算子是一次决策"该有的摩擦。
        /// </summary>
        static readonly string[] KnownTwins = { "create_object", "modify_object" };

        [Fact]
        public void NoNewSingularPluralTwinIsRegistered()
        {
            IReadOnlyCollection<string> registered = RegisteredOperationNames();

            string[] twins = registered
                .Where(name => registered.Contains(name + "s"))
                .OrderBy(x => x, StringComparer.Ordinal)
                .ToArray();

            string[] unexpected = twins.Except(KnownTwins, StringComparer.Ordinal).ToArray();

            Assert.True(unexpected.Length == 0,
                "new singular/batch twins were registered: " + string.Join(", ", unexpected)
                + ". A batch variant of an operation is what the Sequence verb is for — one call, "
                + "N steps, one target lock, one admission. Growing a `…s` twin per operation makes "
                + "the surface grow linearly for no capability that Sequence does not already give.");
        }

        /// <summary>
        /// 冻结的那两对必须**还在**。清单若被人顺手清空，上面那条断言会变成永真 ——
        /// 一条永真的守卫比没有守卫更坏，因为它看起来还在守。
        /// </summary>
        [Fact]
        public void TheFrozenTwinsStillExist()
        {
            IReadOnlyCollection<string> registered = RegisteredOperationNames();

            foreach (string singular in KnownTwins)
            {
                Assert.True(registered.Contains(singular), $"'{singular}' is no longer registered");
                Assert.True(registered.Contains(singular + "s"), $"'{singular}s' is no longer registered");
            }
        }

        /// <summary>
        /// 枚举深度与 <c>RhinoMcpParityTests.EnumerateRegistrations</c> 一致（顶层 <c>*.cs</c>）。
        /// 两处但凡有一处更宽，宽的那处就会把另一处不认的名字判成「已注册」。
        /// </summary>
        static IReadOnlyCollection<string> RegisteredOperationNames()
        {
            var pattern = new Regex(@"Add<[^>]+>\(\s*""(?<name>[a-z0-9_]+)""\s*,\s*""[^""]+""");
            var names = new HashSet<string>(StringComparer.Ordinal);

            foreach (RepoProject project in new[] { RepoProject.Rhino, RepoProject.Grasshopper })
            {
                string directory = Path.Combine(RepoLayout.DirectoryOf(project), "Operations");
                if (!Directory.Exists(directory)) continue;

                foreach (string path in Directory.EnumerateFiles(directory, "*.cs", SearchOption.TopDirectoryOnly))
                {
                    foreach (Match match in pattern.Matches(File.ReadAllText(path)))
                    {
                        names.Add(match.Groups["name"].Value);
                    }
                }
            }

            Assert.True(names.Count > 60, $"only {names.Count} operations found; the scan pattern has drifted");
            return names;
        }
    }
}
