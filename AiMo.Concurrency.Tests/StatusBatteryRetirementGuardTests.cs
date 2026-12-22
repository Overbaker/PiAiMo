// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using AiMo.TestSupport;
using Xunit;

namespace AiMo.Concurrency.Tests
{
    /// <summary>
    /// 「系统状态电池」退役守卫(openspec change `aimo-gh-status-battery-retirement`)。
    ///
    /// 它曾是 `DocumentControllerBootstrapper` 在每个 idle tick 往每份没有 AiMoGH 的文档里插的零端口组件,
    /// 外加选择器 / ScriptRunner / SessionHost 三处为它开的特判。退役后画布上的 AiMoGH 只有两种来源:
    /// 人手放,或会话在执行代码 lane 时按需建。这条守卫钉住「概念不得回潮」:
    /// (1) 那个类不能再出现;(2) 状态电池的符号只允许在 `AiMoComponent.Read` 的兼容注释里提到一次
    /// (旧文件里写过的布尔项要「读到即忽略」,注释得说清为什么)。
    /// </summary>
    public class StatusBatteryRetirementGuardTests
    {
        static readonly Regex Forbidden = new Regex(
            @"DocumentControllerBootstrapper|ConfigureAsSystemStatusBattery|CodexLinkState|EnsureSystemStatusBatteryPorts",
            RegexOptions.Compiled);

        [Fact]
        public void TheBootstrapperFileIsGone()
        {
            string path = RepoLayout.PathOf(RepoProject.Grasshopper, "Pipeline", "DocumentControllerBootstrapper.cs");
            Assert.False(File.Exists(path), "DocumentControllerBootstrapper.cs 回来了:它就是往用户文件里塞状态电池的那个类。");
        }

        [Fact]
        public void NoProductionSourceMentionsTheStatusBatteryMachinery()
        {
            var offenders = RepoLayout.ProductionSources(RepoProject.Grasshopper)
                .Concat(RepoLayout.ProductionSources(RepoProject.Contracts))
                .Concat(RepoLayout.ProductionSources(RepoProject.HostRuntime))
                // 剥注释后扫:注释里允许提到它们(说明「为什么没有了」正需要点名),代码里不行。
                .Select(path => (path, hits: Forbidden.Matches(StripComments(File.ReadAllText(path))).Count))
                .Where(x => x.hits > 0)
                .Select(x => $"{x.path} ({x.hits})")
                .ToList();

            Assert.True(offenders.Count == 0, "状态电池的机件回潮了:\n" + string.Join("\n", offenders));
        }

        static string StripComments(string text) =>
            Regex.Replace(text, @"//[^\n]*|/\*.*?\*/", "", RegexOptions.Singleline);

        [Fact]
        public void TheOnlyRemainingMention_IsTheReadCompatibilityNote()
        {
            // 允许且只允许 AiMoComponent.cs 提到旧的序列化键名 —— 而且只能在注释里(剥掉注释后为 0)。
            string component = RepoLayout.PathOf(RepoProject.Grasshopper, "Component", "AiMoComponent.cs");
            string text = File.ReadAllText(component);
            string stripped = StripComments(text);
            Assert.DoesNotContain("IsSystemStatusBattery", stripped);
            Assert.Contains("IsSystemStatusBattery", text);

            var elsewhere = RepoLayout.ProductionSources(RepoProject.Grasshopper)
                .Where(p => !string.Equals(Path.GetFullPath(p), Path.GetFullPath(component), System.StringComparison.OrdinalIgnoreCase))
                .Where(p => File.ReadAllText(p).Contains("SystemStatusBattery"))
                .ToList();
            Assert.True(elsewhere.Count == 0, "SystemStatusBattery 出现在兼容注释之外:\n" + string.Join("\n", elsewhere));
        }
    }
}
