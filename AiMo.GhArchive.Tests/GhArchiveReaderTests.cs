// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Xml.Linq;
using GH_IO.Serialization;
using GH_IO.Types;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.GhArchive.Tests
{
    /// <summary>
    /// 离线归档读取（tasks 4.1–4.3、4.7）。
    ///
    /// 本工程存在的唯一理由是**读 <c>.gh</c> 不需要 Rhino**。那条性质不是靠约定维持的：
    /// 下面既断言真实归档能读通，也断言读完之后 RhinoCommon 与 Grasshopper 主程序集都没被加载。
    /// </summary>
    public class GhArchiveReaderTests
    {
        static readonly string RepoRoot = RepoLayout.Root;

        /// <summary>
        /// Boss 手画的真实画布，含重叠 group、嵌套 group、第三方插件与游离对象。
        /// 构造出来的图证明不了归档格式，只有真文件能。
        /// </summary>
        static string SamplePath => RepoLayout.RootPath("TestData", "gh-samples", "sample-渐变_区间映射-v2.gh");

        [Fact]
        public void RealArchiveParsesWithNeitherRhinoCommonNorGrasshopperLoaded()
        {
            GH_Archive archive = GhArchiveReader.ReadFile(SamplePath);

            GH_IChunk objects = archive.GetRootNode.FindChunk("Definition").FindChunk("DefinitionObjects");
            int declared = objects.Items.Cast<GH_Item>().First(item => item.Name == "ObjectCount")._int32;
            int actual = objects.Chunks.Cast<GH_IChunk>().Count(chunk => chunk.Name == "Object");

            Assert.Equal(110, declared);
            Assert.Equal(declared, actual);

            Assert.DoesNotContain("RhinoCommon", LoadedAssemblyNames());
            Assert.DoesNotContain("Grasshopper", LoadedAssemblyNames());
        }

        /// <summary>
        /// 反序列化当场就要 <c>System.Drawing</c>（栈在 <c>GH_Item.ReadBinaryData</c>），与读不读缩略图无关。
        /// 这条把该事实钉住：哪天有人以为"不碰缩略图就能省掉这个依赖"，先来看这里。
        /// </summary>
        [Fact]
        public void ParsingMaterializesSystemDrawingEvenThoughNoThumbnailIsRead()
        {
            GhArchiveReader.ReadFile(SamplePath);

            Assert.Contains("System.Drawing.Common", LoadedAssemblyNames());
        }

        [Fact]
        public void ExtensionDecidesFormatAndUnknownExtensionsFallBackToBinary()
        {
            Assert.Equal(GhArchiveFormat.Binary, GhArchiveReader.DetectFormat("a.gh"));
            Assert.Equal(GhArchiveFormat.Xml, GhArchiveReader.DetectFormat("a.ghx"));
            Assert.Equal(GhArchiveFormat.Xml, GhArchiveReader.DetectFormat("a.GHX"));
            Assert.Equal(GhArchiveFormat.Binary, GhArchiveReader.DetectFormat("a.bin"));
        }

        /// <summary>
        /// GH_IO 遇到坏字节不是返回 false，而是让内部 BinaryReader 的异常穿出来（实测 <c>EndOfStreamException</c>，
        /// 栈在 <c>GH_Chunk.Read</c>）。类型没有约定，所以读取器把它们收敛成同一个，
        /// 并保留 <c>InnerException</c> —— 丢了它，坏文件的诊断就只剩一句"读不了"。
        /// </summary>
        [Theory]
        [InlineData(new byte[] { 1, 2, 3, 4 })]
        [InlineData(new byte[0])]
        public void MalformedBytesCollapseIntoOneExceptionTypeWithTheOriginalCausePreserved(byte[] bytes)
        {
            var failure = Assert.Throws<InvalidDataException>(
                () => GhArchiveReader.Read(bytes, GhArchiveFormat.Binary));

            Assert.NotNull(failure.InnerException);
        }

        [Fact]
        public void MalformedXmlIsRejectedThroughTheSamePath()
        {
            Assert.Throws<InvalidDataException>(
                () => GhArchiveReader.Read(Encoding.UTF8.GetBytes("<not-an-archive/>"), GhArchiveFormat.Xml));
        }

        // ------------------------------------------------------------ 守卫

        /// <summary>
        /// 4.3：<c>WriteToFile</c> / <c>ReadFromFile</c> 会拉进 <c>System.Windows.Forms</c>，
        /// 非 Windows 上直接 <c>FileNotFoundException</c>。它们看着比手动读字节顺手得多，
        /// 所以这条守卫拦的是"后来者顺手改回去"，不是拦当前代码。
        /// </summary>
        [Fact]
        public void ArchiveSourcesNeverUseTheFileHelpersThatDragInWinForms()
        {
            string[] offenders = Directory
                .GetFiles(RepoLayout.DirectoryOf(RepoProject.GhArchive), "*.cs", SearchOption.AllDirectories)
                .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}"))
                .Where(path =>
                {
                    string text = File.ReadAllText(path);
                    return CallsHelper(text, "WriteToFile") || CallsHelper(text, "ReadFromFile");
                })
                .Select(path => Path.GetRelativePath(RepoRoot, path))
                .ToArray();

            Assert.True(offenders.Length == 0, "GH_IO file helpers drag in System.Windows.Forms: " + string.Join(", ", offenders));
        }

        /// <summary>
        /// 4.1：绑 GH_IO 的工程之间，Grasshopper 版本必须逐字一致。版本漂移在装载期才炸
        /// <c>MissingMethodException</c>，编译期一片绿——仓内已经为此付过一次代价。
        /// <c>AiMo.Router</c> 是第四处：router 自己执行离线归档操作，因而也绑 GH_IO。
        ///
        /// **按宿主代分组，而不是全仓一个版本**（2026-08-30 `AiMo.Grasshopper` 上双目标后重述）：
        /// net48 产物跑在 Rhino 7 里、net8 产物跑在 Rhino 8 里，两者绑不同的 Grasshopper
        /// 本就是双目标的**目的**。真正的不变量是"同一代宿主内不得漂移"——
        /// 把它放宽成"只查第一处"等于把守卫作废。
        ///
        /// 已知边界两条：
        /// ① net48 这一代**目前只有 <c>AiMo.Grasshopper</c> 一个绑定者**，无从漂移，故该组实际未受保护。
        ///    将来任何工程加 net48 目标并绑 GH_IO 时，这条会自动开始生效。
        /// ② 对处在同一依赖链上的工程（如 <c>AiMo.GhArchive</c> → 本测试工程），NuGet 的
        ///    <c>NU1605</c> 会先一步拦下降级，构建直接失败、测试根本不跑。本守卫真正独占覆盖的
        ///    是**不在依赖链上**的绑定者 —— <c>AiMo.Grasshopper</c> 正是那一个。
        ///    （反向验证必须挑它注入，否则只会验到 NuGet 而验不到守卫。）
        /// </summary>
        [Fact]
        public void GrasshopperVersionIsIdenticalWithinEachHostGeneration()
        {
            string[] projects =
            {
                "Grasshopper/AiMo.Grasshopper.csproj",
                "GhArchive/AiMo.GhArchive.csproj",
                "GhArchiveTests/AiMo.GhArchive.Tests.csproj",
                "Router/AiMo.Router.csproj",
            };

            var byGeneration = new Dictionary<string, List<string>>(StringComparer.Ordinal);
            foreach (string project in projects)
            {
                foreach ((string generation, string version) in GrasshopperBindings(project))
                {
                    if (!byGeneration.TryGetValue(generation, out List<string>? versions))
                    {
                        byGeneration[generation] = versions = new List<string>();
                    }
                    versions.Add($"{project} -> {version}");
                }
            }

            Assert.NotEmpty(byGeneration);
            foreach (KeyValuePair<string, List<string>> generation in byGeneration)
            {
                string[] distinct = generation.Value
                    .Select(entry => entry.Substring(entry.IndexOf("-> ", StringComparison.Ordinal) + 3))
                    .Distinct(StringComparer.Ordinal)
                    .ToArray();

                Assert.True(distinct.Length == 1,
                    $"Grasshopper 版本在 {generation.Key} 这一代里漂移了: " + string.Join(", ", generation.Value));
            }
        }

        /// <summary>
        /// 取一个工程里所有 Grasshopper 包引用，按它作用的**宿主代**展开。
        /// 无条件的引用作用于该工程的每个 TFM——多目标工程里那等于同时进两代。
        /// </summary>
        static IEnumerable<(string Generation, string Version)> GrasshopperBindings(string relativePath)
        {
            XDocument project = LoadProject(relativePath);

            string[] targets = project.Descendants()
                .Where(x => x.Name.LocalName is "TargetFramework" or "TargetFrameworks")
                .SelectMany(x => x.Value.Split(';'))
                .Select(x => x.Trim())
                .Where(x => x.Length > 0)
                .Select(GenerationOf)
                .Distinct(StringComparer.Ordinal)
                .ToArray();

            foreach (XElement reference in project.Descendants("PackageReference")
                         .Where(x => (string?)x.Attribute("Include") == "Grasshopper"))
            {
                string version = (string?)reference.Attribute("Version") ?? "";
                string condition = (string?)reference.Attribute("Condition") ?? "";

                foreach (string generation in targets)
                {
                    // 条件为空 = 对每个 TFM 都生效；否则只对条件里点名的那一代生效。
                    if (condition.Length == 0 || condition.Contains(generation, StringComparison.Ordinal))
                    {
                        yield return (generation, version);
                    }
                }
            }
        }

        /// <summary>TFM → 宿主代。`net8.0-windows` 与 `net8.0` 是同一代。</summary>
        static string GenerationOf(string targetFramework) =>
            targetFramework.StartsWith("net4", StringComparison.Ordinal) ? "net48" : "net8";

        /// <summary>
        /// F6a：6.0.0 与 <c>EnableUnixSupport</c> 必须同时在位，缺一个离线路径在 Linux 上就不可用。
        /// ⚠ 开关是 runtimeconfig 属性，**类库的 template 不会传播给宿主**，所以它必须钉在**测试宿主**这一侧；
        /// 将来任何走离线路径的可执行工程都要自己配一份，否则这里全绿、那边一跑就炸。
        /// </summary>
        [Fact]
        public void SystemDrawingIsPinnedToTheOnlyVersionThatWorksOnLinuxAndItsSwitchIsOn()
        {
            Assert.Equal("6.0.0", PackageVersion(RepoLayout.RelativeProjectFile(RepoProject.GhArchive), "System.Drawing.Common"));

            string template = File.ReadAllText(
                RepoLayout.PathOf(RepoProject.GhArchiveTests, "runtimeconfig.template.json"));
            Assert.Contains("System.Drawing.EnableUnixSupport", template);

            Assert.True(AppContext.TryGetSwitch("System.Drawing.EnableUnixSupport", out bool enabled));
            Assert.True(enabled, "The switch is declared but did not reach the runtime; check runtimeconfig.template.json.");
        }

        /// <summary>
        /// 4.1：本工程不得引用 RhinoCommon 或 Grasshopper 主程序集。
        /// 运行期断言（上面那条）只覆盖被执行到的路径；这条从工程文件把整包引用堵死。
        /// </summary>
        [Fact]
        public void TheArchiveProjectPullsInGhIoAloneAndNeverTheWholeGrasshopperPackage()
        {
            XDocument project = LoadProject(RepoProject.GhArchive);

            Assert.DoesNotContain(
                project.Descendants("PackageReference"),
                element => (string?)element.Attribute("Include") == "RhinoCommon");

            XElement grasshopper = Assert.Single(project.Descendants("PackageReference")
                .Where(element => (string?)element.Attribute("Include") == "Grasshopper"));
            Assert.Equal("all", (string?)grasshopper.Attribute("ExcludeAssets"));

            Assert.Equal("GH_IO", (string?)Assert.Single(project.Descendants("Reference")).Attribute("Include"));
        }

        // ------------------------------------------------------------ 辅助

        static bool CallsHelper(string source, string member)
        {
            // 注释与本守卫自身的说明文字里出现这两个名字是允许的，拦的是真实调用点。
            return source.Contains(member + "(", StringComparison.Ordinal);
        }

        static string[] LoadedAssemblyNames()
            => AppDomain.CurrentDomain.GetAssemblies().Select(assembly => assembly.GetName().Name ?? "").ToArray();

        static XDocument LoadProject(RepoProject project) =>
            LoadProject(RepoLayout.RelativeProjectFile(project));

        static XDocument LoadProject(string relativePath)
        {
            string path = RepoLayout.Resolve(relativePath);
            Assert.True(File.Exists(path), $"Project not found: {relativePath}");
            return XDocument.Load(path);
        }

        static string PackageVersion(string relativePath, string packageId)
        {
            XElement reference = Assert.Single(LoadProject(relativePath).Descendants("PackageReference")
                .Where(element => (string?)element.Attribute("Include") == packageId));
            return (string?)reference.Attribute("Version") ?? "";
        }

    }
}
