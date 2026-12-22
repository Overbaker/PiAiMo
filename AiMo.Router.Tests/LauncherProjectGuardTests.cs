// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using System.Xml.Linq;
using AiMo.Common.Router;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.Router.Tests
{
    /// <summary>
    /// `AiMo.Launcher` 的结构性守卫。它是**唯一**启动 router 的组件，
    /// 而它的产物落在 `AiMoOutput\` 根目录、与 `.rhp` / `.gha` 同级 ——
    /// 这两点合起来决定了它必须比别的工程更克制。
    /// </summary>
    public class LauncherProjectGuardTests
    {
        static string RepoRoot()
        {
            DirectoryInfo? dir = new DirectoryInfo(AppContext.BaseDirectory);
            while (dir != null && !File.Exists(Path.Combine(dir.FullName, "AiMo.sln"))) dir = dir.Parent;
            return dir?.FullName ?? throw new InvalidOperationException("Cannot locate repository root (AiMo.sln).");
        }

        static XDocument LauncherProject() =>
            XDocument.Load(RepoLayout.ProjectFile(RepoProject.Launcher));

        /// <summary>
        /// 🔴 没有任何包可以往产物目录里放运行时程序集。
        ///
        /// 产物与插件同处一个目录，任何第三方程序集都会落在 `.rhp` 旁边。
        /// 进 Rhino 进程的包必须等于宿主自带版本（Newtonsoft 13.0.3）——
        /// 同名不同版本互相覆盖过一次，症状是编译全绿、装载即 `MissingMethodException`。
        ///
        /// ⚠️ **这条断言最初写成「PackageReference 数量为 0」，那是个代理指标，不是性质本身。**
        /// 2026-08-20 的真机构建证明它不够：启动器是 WinExe，MSBuild 会把**传递依赖**的
        /// 运行时资产一并复制出来，于是 `AiMo.Common` 引用的 Newtonsoft.Json
        /// 照样落进了插件目录，而守卫全绿。改成断言真正要的那件事：
        /// **任何包引用都必须 `ExcludeAssets` 含 `runtime`。**
        /// </summary>
        [Fact]
        public void NoPackageMayContributeRuntimeAssemblies()
        {
            var offenders = LauncherProject()
                .Descendants("PackageReference")
                .Where(element =>
                {
                    string excluded = (string?)element.Attribute("ExcludeAssets") ?? "";
                    return !excluded.Split(';', ',')
                        .Select(part => part.Trim())
                        .Any(part =>
                            part.Equals("runtime", StringComparison.OrdinalIgnoreCase)
                            || part.Equals("all", StringComparison.OrdinalIgnoreCase));
                })
                .Select(element => (string?)element.Attribute("Include") ?? "")
                .ToArray();

            Assert.True(
                offenders.Length == 0,
                "这些包会把运行时程序集放到 .rhp/.gha 旁边，必须 ExcludeAssets=\"runtime\"：" + string.Join(", ", offenders));
        }

        /// <summary>
        /// 🔴 输出路径不得用 `$(SolutionDir)`。
        ///
        /// 它只在经 `.sln` 构建时有定义。单独 `dotnet build AiMo.Launcher.csproj` 会让它
        /// 静默回落成**工程目录**，产物落进 `AiMo.Launcher\AiMoOutput\` 这种没人加载的地方，
        /// **而构建照样报 0 错误**。这个坑在 AiMo.Rhino 上真踩过，改动看起来完全无效。
        /// </summary>
        [Fact]
        public void TheLauncherOutputPathSurvivesASingleProjectBuild()
        {
            string outputPath = LauncherProject()
                .Descendants("OutputPath")
                .Select(element => element.Value)
                .SingleOrDefault() ?? "";

            Assert.DoesNotContain("$(SolutionDir)", outputPath, StringComparison.Ordinal);
            Assert.Contains("$(MSBuildThisFileDirectory)", outputPath, StringComparison.Ordinal);
        }

        [Fact]
        public void TheLauncherEmbedsTheProductIcon()
        {
            var project = LauncherProject();
            Assert.Equal("Aimo.ico", project.Descendants("ApplicationIcon").Single().Value);
            Assert.Contains(project.Descendants("Resource"), item =>
                string.Equals((string?)item.Attribute("Include"), "Aimo.ico", StringComparison.OrdinalIgnoreCase));
            string launcherDirectory = Path.GetDirectoryName(RepoLayout.ProjectFile(RepoProject.Launcher))!;
            Assert.True(File.Exists(Path.Combine(launcherDirectory, "Aimo.ico")));
        }

        [Fact]
        public void TheCompatibilityUnlockEntryOnlyStartsTheLauncher()
        {
            string source = File.ReadAllText(Path.Combine(RepoRoot(), RepoLayout.DirectoryName(RepoProject.Output), "unlock.bat"));
            Assert.Contains("AiMo.Launcher.exe", source, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("Unblock-File", source, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("ExecutionPolicy", source, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("powershell", source, StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// 产物落 `AiMoOutput\` 根目录而不是 `lib\`。
        ///
        /// `lib\` 有两个写者（`AiMo.Editor` 与 `AiMo.Router`），同名 dll 后写者赢，
        /// 而 MSBuild 按各工程自己的增量缓存判断「输出已最新」，看不见别人换掉了文件。
        /// 启动器不去趟这摊浑水。
        /// </summary>
        [Fact]
        public void TheLauncherShipsBesideThePluginsNotInsideLib()
        {
            string outputPath = LauncherProject().Descendants("OutputPath").Single().Value;
            Assert.EndsWith(RepoLayout.DirectoryName(RepoProject.Output) + @"\", outputPath, StringComparison.Ordinal);
        }

        /// <summary>
        /// 启动参数只有 `--owner-pid`。
        ///
        /// 退役前那版还传 `--remote-endpoint` 与 `AIMO_ROUTER_TOKEN`，两者随远程承载一起删除。
        /// 这条断言让它们回不来 —— 回来的那天 router 也不认识它们了。
        /// </summary>
        [Fact]
        public void TheStartSpecCarriesOnlyTheOwnerPid()
        {
            var arguments = RouterStartSpec.Arguments(4321).ToArray();

            Assert.Equal(new[] { "--owner-pid", "4321" }, arguments);
            Assert.DoesNotContain(arguments, argument =>
                argument.Contains("remote", StringComparison.OrdinalIgnoreCase)
                || argument.Contains("token", StringComparison.OrdinalIgnoreCase)
                || argument.Contains("endpoint", StringComparison.OrdinalIgnoreCase));
        }

        /// <summary>
        /// owner pid 必须为正。0 会被 router 当成「没人看护」，
        /// 于是它变成一个不随任何人生灭的常驻进程 —— 那正是这套设计要避免的东西。
        /// </summary>
        [Theory]
        [InlineData(0)]
        [InlineData(-1)]
        public void TheStartSpecRejectsAnUnusableOwnerPid(int ownerPid)
        {
            Assert.Throws<ArgumentOutOfRangeException>(() => RouterStartSpec.Arguments(ownerPid));
        }

        /// <summary>
        /// 参数以**列表**交出，不是拼好的字符串。
        ///
        /// 拼字符串要自己处理引号与空格，而 AiMo 的安装路径恰恰常含空格。
        /// 交列表则由 `ProcessStartInfo.ArgumentList` 负责转义。
        /// </summary>
        [Fact]
        public void TheStartSpecKeepsArgumentsSeparate()
        {
            var arguments = RouterStartSpec.Arguments(7);
            Assert.Equal(2, arguments.Count);
            Assert.All(arguments, argument => Assert.DoesNotContain(' ', argument));
        }
    }
}
