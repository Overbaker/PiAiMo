// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 依赖图守卫(task 2.8/7.3):AiMo.Grasshopper 是 Grasshopper 插件,不得以任何形式依赖 AiMoWindows(WPF 编辑器进程)。
    /// 共享类型一律走 <c>AiMo.Common</c>。**跨项目 Compile Link 也算依赖边** —— 它绕过项目引用把
    /// 另一个项目的源码编进本程序集,是最容易被忽视的那种耦合。
    /// </summary>
    public class ProjectDependencyGuardTests
    {
        static string RepoRoot => RepoLayout.Root;

        static string ToPlatformPath(string path) => path.Replace('/', Path.DirectorySeparatorChar);

        static XDocument LoadProject(RepoProject project) =>
            LoadProject(RepoLayout.RelativeProjectFile(project));

        static XDocument LoadProject(string relativePath)
        {
            string path = Path.Combine(RepoRoot, relativePath.Replace('\\', Path.DirectorySeparatorChar));
            Assert.True(File.Exists(path), $"Project not found: {relativePath}");
            return XDocument.Load(path);
        }

        static string[] IncludesOf(XDocument project, string itemName)
        {
            return project.Descendants(itemName)
                .Select(x => (string?)x.Attribute("Include") ?? "")
                .ToArray();
        }

        [Fact]
        public void GrasshopperPlugin_HasNoDependencyEdgeToTheEditor()
        {
            XDocument project = LoadProject(RepoProject.Grasshopper);

            // 逐个工程名比对,**不比公共前缀**:今天 Runtime 与 Editor 恰好都以 AiMoWindows 开头,
            // 改名后这个前缀会消失,而一条只认前缀的断言会从"守住了"静默变成"什么都不查"。
            string[] desktopSide =
            {
                RepoLayout.ProjectName(RepoProject.Runtime),
                RepoLayout.ProjectName(RepoProject.Editor),
            };

            void AssertNoEdge(string itemName, string what)
            {
                foreach (string include in IncludesOf(project, itemName))
                {
                    foreach (string desktop in desktopSide)
                    {
                        Assert.False(include.IndexOf(desktop, StringComparison.OrdinalIgnoreCase) >= 0,
                            $"{what} pulls in {desktop}: {include}");
                    }
                }
            }

            AssertNoEdge("ProjectReference", "ProjectReference");
            // Compile Link 是隐蔽的第二种依赖边:2.5 之前 AiMo.Grasshopper 就是这样编入桌面侧源码的。
            AssertNoEdge("Compile", "Compile Include");
            AssertNoEdge("Reference", "Assembly Reference");
        }

        [Fact]
        public void GrasshopperPlugin_GetsSharedGrasshopperTypesFromTheCommonLayer()
        {
            XDocument project = LoadProject(RepoProject.Grasshopper);
            string[] projectReferences = IncludesOf(project, "ProjectReference");
            Assert.Contains(projectReferences, x => x.IndexOf(RepoLayout.ProjectName(RepoProject.Contracts), StringComparison.OrdinalIgnoreCase) >= 0);
        }

        /// <summary>
        /// 跨工程 `Compile Include` 的**唯一**允许清单。
        ///
        /// 原先这条守卫只盯 `AiMo.Grasshopper`，且只按字符串 `AiMoWindows` 拦 —— 于是同一形状指向
        /// `AiMoBridge` 时照样通过。AiMo 2 的重构动机第 3 条点名的正是这个模式（当时指向 AiMoWindows）：
        /// 本仓删掉了那一条，**却把同样的形状留给了 AiMoBridge**。现在改成**按形状拦所有产品工程**。
        ///
        /// 清单只可缩短。测试工程不在此列 —— 它们靠源码链接测 `net8.0-windows` 插件里的纯逻辑，
        /// 是本仓既有且有意的做法（见 `AiMo.Concurrency.Tests`）。
        /// </summary>
        static readonly string[] KnownCrossProjectCompileLinks =
        {
        };

        public static IEnumerable<object[]> ProductProjects()
        {
            foreach (RepoProject project in new[]
            {
                RepoProject.Contracts, RepoProject.Canvas, RepoProject.Operations, RepoProject.HostRuntime,
                RepoProject.Runtime, RepoProject.Editor,
                RepoProject.Rhino, RepoProject.Grasshopper, RepoProject.Launcher, RepoProject.Setup,
                RepoProject.Router, RepoProject.RouterCore, RepoProject.RouterDispatch,
                RepoProject.RouterNamedPipes, RepoProject.GhArchive,
            })
            {
                yield return new object[] { project };
            }
        }

        [Theory]
        [MemberData(nameof(ProductProjects))]
        public void NoProductProjectCompilesAnotherProjectsSource(RepoProject project)
        {
            string file = RepoLayout.ProjectFile(project);
            if (!File.Exists(file)) return;

            string[] crossProject = IncludesOf(XDocument.Load(file), "Compile")
                .Where(x => x.StartsWith("..", StringComparison.Ordinal))
                .Except(KnownCrossProjectCompileLinks, StringComparer.OrdinalIgnoreCase)
                .ToArray();

            Assert.True(crossProject.Length == 0,
                $"{RepoLayout.ProjectName(project)} 编入了别的工程的源码；共享请走 ProjectReference："
                + string.Join(", ", crossProject));
        }

        [Fact]
        public void LegacyGrasshopperIoTypesAreGone()
        {
            // GHScriptIO / GH_ParamSyntaxNodeInfo 已被 GhScriptPackageIO / GhParameterDescriptor 取代,
            // 旧文件必须真正消失,否则两套类型会再次并存漂移。
            Assert.False(File.Exists(RepoLayout.PathOf(RepoProject.Runtime, "GHAiMo", "GHScriptIO.cs")));
            Assert.False(File.Exists(RepoLayout.PathOf(RepoProject.Runtime, "GHAiMo", "GH_ParamSyntaxNodeInfo.cs")));
        }

        /// <summary>
        /// 无窗口执行进程的依赖图守卫(task 6.8)。依赖闭包里**不得**出现 WPF / RoslynPad;
        /// 前端整体在 <c>AiMoWindows.Wpf</c>。只验声明是不够的 —— 依赖是传递的,故沿 ProjectReference
        /// 走完整个闭包。
        ///
        /// 原先还挡 AI 层(<c>AiMo.AI.Abstractions</c>)。该工程已随 2026-08-19 的 Server 遗产清退删除,
        /// 那条断言没有对象了,留着即永真 —— 一并收回。UI 那一半仍然成立,继续守。
        ///
        /// **主体随 7.9 从 `AiMoWindows` CLI 换成 `AiMo.Router`**:守卫保护的从来不是那个工程,
        /// 而是「无窗口执行路径不得混入 UI/AI」这条不变量。只把守卫连同 CLI 一起删掉,
        /// 等于在删除的同时悄悄丢掉一道保护 —— 而 router 现在正是那条路径。
        /// </summary>
        [Fact]
        public void HeadlessExecutableDependencyClosureHasNoUiOrAiLayer()
        {
            var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var forbiddenPackages = new[] { "RoslynPad", "AvalonEdit" };

            void Walk(string projectRelativePath)
            {
                if (!visited.Add(projectRelativePath))
                {
                    return;
                }
                XDocument project = LoadProject(projectRelativePath);

                Assert.DoesNotContain(
                    project.Descendants("UseWPF").Select(x => x.Value),
                    value => string.Equals(value, "true", StringComparison.OrdinalIgnoreCase));

                foreach (string package in IncludesOf(project, "PackageReference"))
                {
                    Assert.DoesNotContain(forbiddenPackages,
                        forbidden => package.IndexOf(forbidden, StringComparison.OrdinalIgnoreCase) >= 0);
                }

                foreach (string reference in IncludesOf(project, "ProjectReference"))
                {
                    Assert.False(
                        reference.IndexOf(RepoLayout.ProjectName(RepoProject.Editor), StringComparison.OrdinalIgnoreCase) >= 0,
                        $"{projectRelativePath} pulls the WPF front end into the skill-run CLI closure.");

                    string directory = Path.GetDirectoryName(projectRelativePath) ?? "";
                    string resolved = Path.GetFullPath(Path.Combine(
                        RepoRoot, directory, reference.Replace('\\', Path.DirectorySeparatorChar)));
                    // 统一成正斜杠:Windows 上 GetRelativePath 给反斜杠,断言就会因平台而异。
                    Walk(Path.GetRelativePath(RepoRoot, resolved).Replace('\\', '/'));
                }
            }

            Walk(RepoLayout.RelativeProjectFile(RepoProject.Router));
            // 走到过运行时工程才算真的走了闭包 —— 否则一个"什么都没访问"的 Walk 也能全绿。
            Assert.Contains(RepoLayout.RelativeProjectFile(RepoProject.Runtime), visited);
        }

        /// <summary>执行进程必须是 Console Exe:WinExe 会给它一个消息循环,窗口就有了藏身之处。</summary>
        [Fact]
        public void HeadlessExecutableIsAConsoleExecutable()
        {
            XDocument project = LoadProject(RepoProject.Router);
            Assert.Equal("Exe", project.Descendants("OutputType").Single().Value);
        }

        /// <summary>
        /// 收敛验收(task 8.8):被取代的 <c>AiMoBridge.Interface</c> 命名空间必须彻底消失。
        /// 只要还有一处引用,就说明两套控制契约仍在并存 —— 那是这次收敛要消灭的东西本身。
        /// </summary>
        [Fact]
        public void LegacyControlContractNamespaceIsGone()
        {
            string[] offenders = ProductionSources()
                .Where(path => File.ReadAllText(path).Contains("AiMoBridge.Interface", StringComparison.Ordinal))
                .Select(path => Path.GetRelativePath(RepoRoot, path))
                .ToArray();

            Assert.True(offenders.Length == 0, "Legacy AiMoBridge.Interface still referenced by: " + string.Join(", ", offenders));
        }

        /// <summary>
        /// 收敛验收(task 8.8):死语义必须真的没了。
        /// <c>ShowWindow</c> 不在此列 —— 它在 GH 打印窗口与 LinkSelect 管理窗口上是无关的 UI 方法名,
        /// 而 skill 请求里那个 <c>ShowWindow</c> 字段随 v2 契约一并删除,由本测试的其余关键词覆盖。
        /// </summary>
        [Theory]
        [InlineData("AutoRun")]
        [InlineData("IExecutorInfo")]
        [InlineData("LastExecutionReport")]
        [InlineData("RunCommandError")]
        [InlineData("RunCommandTime")]
        [InlineData("CreateSessionEx")]
        public void DeadSkillSemanticsAreGone(string token)
        {
            string[] offenders = ProductionSources()
                .Where(path => StripComments(File.ReadAllText(path)).Contains(token, StringComparison.Ordinal))
                .Select(path => Path.GetRelativePath(RepoRoot, path))
                .ToArray();

            Assert.True(offenders.Length == 0, $"Dead semantic '{token}' still present in: " + string.Join(", ", offenders));
        }

        /// <summary>
        /// 死语义 <c>RequestId</c> 的收窄版守卫。
        ///
        /// 先前它和其他 token 一样靠全仓文本扫描,而第一跳帧上有一个**同名但完全不同**的字段:
        /// <c>RouterRequestFrame.RequestId</c> 关联的是「这一次连接上的请求与应答」,断连即失去意义;
        /// 被删掉的那个 <c>RequestId</c> 关联的是「那次运行」,与 <c>RunId</c> 语义重叠 —— 正因重叠才被删。
        /// 文本扫描分不开这两者,只会逼人为它开一个宽泛的目录豁免,而豁免会顺手放过真正的复活。
        /// 改成对**载荷契约类型**做反射断言:范围更窄,判据也更硬。
        /// </summary>
        [Theory]
        [InlineData(typeof(Execution.SkillRunRequest))]
        [InlineData(typeof(Execution.ExecutionRequest))]
        [InlineData(typeof(Execution.ExecutionReport))]
        public void PayloadContractsCarryNoRequestId(Type contract)
        {
            string[] offenders = contract
                .GetMembers(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance)
                .Select(member => member.Name)
                .Where(name => name.IndexOf("RequestId", StringComparison.Ordinal) >= 0)
                .ToArray();

            Assert.True(offenders.Length == 0,
                $"{contract.Name} grew a RequestId again (run identity is RunId): " + string.Join(", ", offenders));
        }

        /// <summary>
        /// 控制管道根动词与服务端处理分支**一一对应**。
        ///
        /// 只断言「动词集恰好是这几个」是不够的 —— 上一轮就出过:`Execute` 与 `CancelRun` 能被解析、
        /// 也在动词集里,但两个 ControlPipeServer 的 switch 都没有对应 case,请求落 `default → UnknownRequest`。
        /// 守卫因此把两个空壳一起锁死,还显得"守住了"。现在直接比对 switch 里的 case 标签。
        /// </summary>
        /// <summary>
        /// 两个宿主的控制管道服务端。**用 MemberData 而不是 InlineData** —— 特性参数必须是编译期常量,
        /// 而路径要经 <see cref="RepoLayout"/> 解析,否则工程改名时这里会是漏网的那一处。
        /// </summary>
        public static IEnumerable<object[]> ControlPipeServers()
        {
            yield return new object[] { RepoLayout.RelativePathOf(RepoProject.Rhino, "Pipeline", "ControlPipeServer.cs") };
            yield return new object[] { RepoLayout.RelativePathOf(RepoProject.Grasshopper, "Pipeline", "ControlPipeServer.cs") };
        }

        [Theory]
        [MemberData(nameof(ControlPipeServers))]
        public void EveryControlVerbHasAHandlerBranch(string serverPath)
        {
            string code = StripComments(File.ReadAllText(Path.Combine(RepoRoot, ToPlatformPath(serverPath))));

            var handled = new HashSet<string>(
                Regex.Matches(code, @"case\s+ControlPipeProtocol\.(\w+Verb)\s*:")
                     .Select(m => m.Groups[1].Value),
                StringComparer.Ordinal);

            var declared = new HashSet<string>(
                typeof(Transport.ControlPipeProtocol)
                    .GetFields(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Static)
                    .Where(f => f.IsLiteral && f.Name.EndsWith("Verb", StringComparison.Ordinal))
                    .Select(f => f.Name),
                StringComparer.Ordinal);

            Assert.True(declared.SetEquals(handled),
                $"{serverPath}: declared verbs {string.Join(",", declared.OrderBy(x => x))} "
                + $"vs handled {string.Join(",", handled.OrderBy(x => x))}");
        }

        /// <summary>
        /// 根动词集必须保持少量(task 7.3)。全部已注册的 typed operation 经 ExecuteV2 + OperationCatalog 承载,
        /// **不为任何工具新增根动词**;执行本身只存在于会话管道上,故根动词里没有 Execute。
        /// </summary>
        [Fact]
        public void ControlPipeVerbSetStaysSmall()
        {
            string[] verbs = Transport.ControlPipeProtocol.KnownVerbs.OrderBy(x => x, StringComparer.Ordinal).ToArray();
            // DescribeLane (host-integration 12.1 / audit I3) is discovery, not a tool: it reads the per-process
            // CapabilityRegistry without a session or target, the way Status reads the instance. Tools still go through
            // ExecuteV2 + OperationCatalog; describe_capabilities stays an operation as its compatibility alias.
            Assert.Equal(new[] { "CancelRun", "CreateSession", "DescribeLane", "ResumeSession", "Status" }, verbs);
        }

        /// <summary>
        /// 报告的 TargetInfo 不得被会话目标**整个覆盖**。
        ///
        /// 身份归会话、世代归执行侧,两者来源不同。直接 <c>report.TargetInfo = sessionTarget;</c>
        /// 会把执行侧刚写进去的世代抹成 0,调用方于是永远读到 0、永远给不出有意义的 expectedGeneration,
        /// 乐观并发就成了摆设 —— 而且四层管道各写了一遍同样的赋值,一处修好不代表别处也修好。
        /// 正确写法是 <c>sessionTarget.WithGeneration(report.TargetInfo?.TargetGeneration ?? 0)</c>。
        /// </summary>
        [Fact]
        public void ReportTargetInfoIsNeverOverwrittenWholesale()
        {
            var offenders = new List<string>();
            foreach (string path in ProductionSources())
            {
                string code = StripComments(File.ReadAllText(path));
                foreach (Match match in Regex.Matches(code, @"\.TargetInfo\s*=\s*([A-Za-z_][\w\.]*)\s*;"))
                {
                    offenders.Add($"{Path.GetRelativePath(RepoRoot, path)}: .TargetInfo = {match.Groups[1].Value};");
                }
            }

            Assert.True(offenders.Count == 0,
                "TargetInfo assigned wholesale (use .WithGeneration(...) to keep the executor's generation): "
                    + string.Join(", ", offenders));
        }

        /// <summary>
        /// 共享输出目录的钉版守卫(2026-07-28 真机故障)。
        ///
        /// AiMoWindows.Wpf / AiMoWindows / AiMo.Router 共用 <c>AiMoOutput\lib\</c> 作输出目录。
        /// 编辑器侧经 RoslynPad.Editor.Windows 要这批包的 9.0.x,CLI/Router 侧沿 Roslyn 4.12.0 只到 8.0.0
        /// —— 两边把同名 dll 复制进同一个目录,后写者赢,编辑器于是死在 InitializeEditor。
        /// 对齐点放在两者的共同上游 AiMo.Compile 上;这里把「钉的版本 == RoslynPad 要的版本」
        /// 做成机器可验证的,免得它退化成一句没人对账的注释。
        /// </summary>
        [Fact]
        public void SharedOutputProjectsAgreeOnOutOfBandPackageVersions()
        {
            XDocument runtime = LoadProject(RepoProject.Runtime);
            var pinned = new Dictionary<string, string?>(StringComparer.Ordinal);
            foreach (string packageId in OutOfBandPackagesSharedWithEditor)
            {
                string? version = PackageVersion(runtime, packageId);
                Assert.False(string.IsNullOrEmpty(version),
                    $"{RepoLayout.ProjectName(RepoProject.Runtime)} 必须显式钉 {packageId} —— 否则它会沿 Roslyn 解析到 8.0.0，"
                    + "并把 8.0.0 的 dll 覆盖进 AiMoWindows.Wpf 共用的 AiMoOutput\\lib\\。");
                pinned[packageId] = version;
            }

            // 这批是 RoslynPad 同一次抬高的 9.0.x,版本参差就说明有人只改了一半。
            Assert.Single(pinned.Values.Distinct(StringComparer.Ordinal));

            string? roslynPad = PackageVersion(LoadProject(RepoProject.Editor), "RoslynPad.Editor.Windows");
            Assert.False(string.IsNullOrEmpty(roslynPad), $"{RepoLayout.ProjectName(RepoProject.Editor)} 不再引用 RoslynPad.Editor.Windows？请一并复核本守卫。");

            string? required = CompositionVersionRequiredBy(roslynPad!);
            // 纯离线检出(NuGet 缓存里没有该包)时跳过这一子断言,上面的"必须钉版"仍然生效。
            if (required != null)
            {
                Assert.Equal(required, pinned["System.Composition"]);
            }
        }

        /// <summary>
        /// 编辑器与 CLI/Router 共用 <c>AiMoOutput\lib\</c> 时会互相覆盖的包。
        ///
        /// 判据是「不在 net8.0 共享框架内 + RoslynPad 把它抬到了 9.0.x」:满足这两条才会真正落盘、
        /// 才可能被降级覆盖。名单由三份 deps.json 交叉比对得出(2026-07-28),冲突面恰好是这两组;
        /// System.Reflection.Metadata / System.Collections.Immutable / System.Text.Json 虽也被抬高,
        /// 但属共享框架自带,本工程不复制,故不在此列。
        /// </summary>
        static readonly string[] OutOfBandPackagesSharedWithEditor =
        {
            "System.Composition",
            "System.IO.Pipelines",
        };

        /// <summary>
        /// 共享输出目录的产物守卫。上一条看住声明,这一条看住磁盘 —— 因为 MSBuild 按各工程自己的
        /// 增量缓存判断"输出已最新",看不见别的工程换掉了同名文件,降级会在增量构建里悄悄复发。
        /// CoreCLR 在应用目录找到**低于**请求版本的程序集时报的是"文件找不到",现场极难反推,
        /// 所以这里直接拿每份 deps.json 声明的 assemblyVersion 与磁盘实际版本对账。
        /// </summary>
        [Fact]
        public void SharedOutputDirectoryCarriesNoDowngradedAssembly()
        {
            string libDir = RepoLayout.PathOf(RepoProject.Output, "lib");
            if (!Directory.Exists(libDir))
            {
                return; // 还没构建过,没有产物可对账。
            }

            var offenders = new List<string>();
            foreach (string depsPath in Directory.EnumerateFiles(libDir, "*.deps.json"))
            {
                foreach ((string fileName, Version declared) in DeclaredRuntimeAssemblies(depsPath))
                {
                    string dll = Path.Combine(libDir, fileName);
                    // 共享框架自带的条目不落盘,不是缺陷。
                    if (!File.Exists(dll)) continue;

                    Version? actual;
                    try
                    {
                        actual = System.Reflection.AssemblyName.GetAssemblyName(dll).Version;
                    }
                    catch (BadImageFormatException)
                    {
                        continue; // 原生 dll,没有程序集版本。
                    }

                    if (actual != null && actual < declared)
                    {
                        offenders.Add($"{Path.GetFileName(depsPath)} 需要 {fileName} {declared},磁盘上是 {actual}");
                    }
                }
            }

            Assert.True(offenders.Count == 0,
                $"{RepoLayout.DirectoryName(RepoProject.Output)}\\lib\\ 里有被降级覆盖的程序集(共用输出目录的工程解析到了不同版本): "
                    + string.Join("; ", offenders));
        }

        static string? PackageVersion(XDocument project, string packageId)
        {
            return project.Descendants("PackageReference")
                .Where(x => string.Equals((string?)x.Attribute("Include"), packageId, StringComparison.OrdinalIgnoreCase))
                .Select(x => (string?)x.Attribute("Version") ?? (string?)x.Element("Version"))
                .FirstOrDefault(version => !string.IsNullOrEmpty(version));
        }

        /// <summary>从 NuGet 缓存里的 nuspec 读出 RoslynPad 传递要求的 System.Composition 版本。</summary>
        static string? CompositionVersionRequiredBy(string roslynPadVersion)
        {
            string packagesRoot = Environment.GetEnvironmentVariable("NUGET_PACKAGES")
                ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nuget", "packages");
            string packageDir = Path.Combine(packagesRoot, "roslynpad.editor.windows", roslynPadVersion);
            if (!Directory.Exists(packageDir)) return null;

            string? nuspec = Directory.EnumerateFiles(packageDir, "*.nuspec").FirstOrDefault();
            if (nuspec == null) return null;

            Match match = Regex.Match(File.ReadAllText(nuspec),
                @"<dependency\s+id=""System\.Composition""\s+version=""([^""]+)""");
            return match.Success ? match.Groups[1].Value : null;
        }

        static IEnumerable<(string FileName, Version Version)> DeclaredRuntimeAssemblies(string depsPath)
        {
            using var document = System.Text.Json.JsonDocument.Parse(File.ReadAllText(depsPath));
            if (!document.RootElement.TryGetProperty("targets", out var targets)) yield break;

            foreach (var target in targets.EnumerateObject())
            {
                foreach (var library in target.Value.EnumerateObject())
                {
                    if (!library.Value.TryGetProperty("runtime", out var runtime)) continue;
                    foreach (var asset in runtime.EnumerateObject())
                    {
                        if (!asset.Value.TryGetProperty("assemblyVersion", out var declared)) continue;
                        if (!Version.TryParse(declared.GetString(), out Version? parsed)) continue;
                        yield return (Path.GetFileName(asset.Name.Replace('\\', '/')), parsed);
                    }
                }
            }
        }

        static IEnumerable<string> ProductionSources()
        {
            RepoProject[] projects =
            {
                RepoProject.Rhino, RepoProject.Grasshopper, RepoProject.Editor,
                RepoProject.Runtime, RepoProject.Contracts,
            };
            foreach (RepoProject project in projects)
            {
                foreach (string path in RepoLayout.ProductionSources(project))
                {
                    yield return path;
                }
            }
        }

        /// <summary>剥掉注释,免得"我们已经删掉 X 了"这句说明本身让守卫变红。</summary>
        static string StripComments(string code)
        {
            code = System.Text.RegularExpressions.Regex.Replace(code, @"/\*.*?\*/", "", System.Text.RegularExpressions.RegexOptions.Singleline);
            return System.Text.RegularExpressions.Regex.Replace(code, @"//[^\r\n]*", "");
        }
    }
}
