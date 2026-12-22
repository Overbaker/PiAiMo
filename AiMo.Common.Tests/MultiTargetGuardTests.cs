// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Xml.Linq;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 多目标守卫（M3）。两条：
    ///
    /// **P9** —— 工程文件里不得再出现 <c>$(SolutionDir)</c>。它只在经 .sln 构建时有定义；
    /// 单独构建工程时解析成**项目目录**，产物落到 <c>&lt;工程&gt;\AiMoOutput\</c> 而没人去那儿找，
    /// **且构建照样报 0 错误**。这个坑咬过两次（AiMo.Rhino 一次改动看似完全无效；
    /// 2026-08-30 交叉构建 Windows apphost 时 AiMoWindows.Wpf 又一次）。
    ///
    /// **P4** —— 双目标程序集的两个 TFM 公开面必须相等。net48 那一份**没有任何测试会执行它**
    /// （五个测试工程都是 net8.0，真机验证走 windows-test-host），所以「两边导出的类型一致」是本机能给出的
    /// 最强保证：<c>#if</c> 分叉一旦不慎改到了类型的可见性或存在性，这里会当场变红，
    /// 而不是等到 Rhino 7 上装载失败。
    /// </summary>
    public class MultiTargetGuardTests
    {
        /// <summary>公开面必须逐 TFM 相等的程序集。宿主插件不在此列——它们的公开面不是契约。</summary>
        static readonly RepoProject[] MultiTargetedContracts =
        {
            RepoProject.Contracts, RepoProject.Canvas, RepoProject.Operations,
            RepoProject.HostRuntime, RepoProject.Core,
        };

        [Fact]
        public void NoProjectResolvesItsOutputThroughSolutionDir()
        {
            string[] offenders = Directory
                .GetFiles(RepoLayout.Root, "*.csproj", SearchOption.AllDirectories)
                .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}"))
                // 剥掉 XML 注释再查:五个工程里都写着"不要用 $(SolutionDir)，理由是……"，
                // 不剥的话这句说明本身让守卫变红——与 ProjectDependencyGuardTests 的 StripComments 同因。
                .Where(path => StripXmlComments(File.ReadAllText(path))
                    .Contains("$(SolutionDir)", StringComparison.Ordinal))
                .Select(path => Path.GetRelativePath(RepoLayout.Root, path))
                .OrderBy(x => x, StringComparer.Ordinal)
                .ToArray();

            Assert.True(offenders.Length == 0,
                "这些工程仍用 $(SolutionDir)，单独构建时产物会落到项目目录下且不报错: "
                + string.Join(", ", offenders));
        }

        [Theory]
        [MemberData(nameof(MultiTargetedProjects))]
        public void BothTargetFrameworksExportTheSameTypes(RepoProject project)
        {
            string[] targets = TargetFrameworksOf(project);
            Assert.True(targets.Length == 2, $"{project} 不再是双目标了: {string.Join(";", targets)}");

            var byTarget = targets.ToDictionary(
                tfm => tfm,
                tfm => ExportedTypes(AssemblyPath(project, tfm)),
                StringComparer.Ordinal);

            string[] names = byTarget.Keys.ToArray();
            string[] only0 = byTarget[names[0]].Except(byTarget[names[1]], StringComparer.Ordinal).ToArray();
            string[] only1 = byTarget[names[1]].Except(byTarget[names[0]], StringComparer.Ordinal).ToArray();

            Assert.True(only0.Length == 0 && only1.Length == 0,
                $"{project} 两个 TFM 的公开面不一致。"
                + $" 只在 {names[0]}: [{string.Join(", ", only0)}]"
                + $" 只在 {names[1]}: [{string.Join(", ", only1)}]");
        }

        public static IEnumerable<object[]> MultiTargetedProjects() =>
            MultiTargetedContracts.Select(project => new object[] { project });

        /// <summary>
        /// 工程文件声明的 <c>AssemblyName</c> 必须等于 <see cref="RepoLayout"/> 记的那个。
        ///
        /// 🔴 **由一次无声改名催生**（2026-08-31，M5a）：把两个最用户可见的产物从
        /// <c>AiMo3D.rhp</c> / <c>AiMoInGH.gha</c> 改成 <c>AiMo.Rhino.rhp</c> / <c>AiMo.Grasshopper.gha</c>
        /// 之后，全仓 1,108 个测试**一个都没红** —— 产物名此前没有任何断言。
        /// 与「用户脚本契约」是同一类盲区：最对外的那一层反而没人守。
        ///
        /// 把两处绑在一起之后，改了 csproj 而忘了 RepoLayout（或反之）会当场红，
        /// 而 RepoLayout 是 M0 立起来的唯一路径来源 —— 守卫、部署脚本、文档都从它派生。
        /// </summary>
        [Theory]
        [MemberData(nameof(ProjectsWithAnExplicitAssemblyName))]
        public void DeclaredAssemblyNameMatchesTheLayoutTable(RepoProject project)
        {
            string declared = XDocument.Load(RepoLayout.ProjectFile(project))
                .Descendants()
                .Where(x => x.Name.LocalName == "AssemblyName")
                .Select(x => x.Value.Trim())
                .SingleOrDefault() ?? RepoLayout.ProjectName(project);

            Assert.Equal(RepoLayout.AssemblyName(project), declared);
        }

        public static IEnumerable<object[]> ProjectsWithAnExplicitAssemblyName()
        {
            foreach (RepoProject project in new[]
            {
                RepoProject.Rhino, RepoProject.Grasshopper, RepoProject.Contracts,
                RepoProject.Canvas, RepoProject.Operations, RepoProject.HostRuntime,
                RepoProject.Core, RepoProject.Launcher, RepoProject.Setup,
            })
            {
                yield return new object[] { project };
            }
        }

        /// <summary>
        /// P2（M5）：**工程名 = 程序集名 = 根命名空间**。
        ///
        /// M5 之前这三者在七个工程里各不相同（`AiMoRhino` 的程序集叫 `AiMo3D`、
        /// `AiMoWindows.Runtime` 与 `AiMoWindows.Wpf` 共用 `AiMoWindows.*` 命名空间…）。
        /// 那种错配本身不报错，只让人找不到东西 —— 正是 M5 要消除的。
        ///
        /// 例外只有一条且写在这里：<see cref="RepoProject.Canvas"/> / <see cref="RepoProject.Operations"/> /
        /// <see cref="RepoProject.HostRuntime"/> 的根命名空间刻意在 <c>AiMo.Common</c> 之下 ——
        /// M1 拆分它们时的判据就是「拆工程不动命名空间」，动了就要改 261 个调用点且毫无收益。
        /// </summary>
        [Theory]
        [MemberData(nameof(ProjectsWhereAllThreeNamesMustAgree))]
        public void ProjectNameEqualsAssemblyNameEqualsRootNamespace(RepoProject project)
        {
            XDocument doc = XDocument.Load(RepoLayout.ProjectFile(project));
            string Declared(string element, string fallback) =>
                doc.Descendants().Where(x => x.Name.LocalName == element)
                   .Select(x => x.Value.Trim()).SingleOrDefault() ?? fallback;

            string name = RepoLayout.ProjectName(project);
            Assert.Equal(name, Declared("AssemblyName", name));
            Assert.Equal(name, Declared("RootNamespace", name));
        }

        public static IEnumerable<object[]> ProjectsWhereAllThreeNamesMustAgree()
        {
            foreach (RepoProject project in new[]
            {
                RepoProject.Contracts, RepoProject.Core, RepoProject.Rhino, RepoProject.Grasshopper,
                RepoProject.Runtime, RepoProject.Editor, RepoProject.Launcher, RepoProject.Setup,
                RepoProject.Router, RepoProject.RouterCore, RepoProject.RouterDispatch,
                RepoProject.RouterNamedPipes, RepoProject.GhArchive,
            })
            {
                yield return new object[] { project };
            }
        }

        static string StripXmlComments(string xml) =>
            System.Text.RegularExpressions.Regex.Replace(xml, "<!--.*?-->", "",
                System.Text.RegularExpressions.RegexOptions.Singleline);

        static string[] TargetFrameworksOf(RepoProject project) =>
            XDocument.Load(RepoLayout.ProjectFile(project))
                .Descendants()
                .Where(x => x.Name.LocalName == "TargetFrameworks")
                .SelectMany(x => x.Value.Split(';'))
                .Select(x => x.Trim())
                .Where(x => x.Length > 0)
                .Distinct(StringComparer.Ordinal)
                .ToArray();

        static string AssemblyPath(RepoProject project, string targetFramework)
        {
            string path = Path.Combine(
                RepoLayout.DirectoryOf(project), "bin", "Debug", targetFramework,
                RepoLayout.AssemblyName(project) + ".dll");

            Assert.True(File.Exists(path),
                $"没有 {targetFramework} 的产物: {path}。"
                + " 本守卫要求先跑一次全解决方案构建（dotnet build AiMo.sln -p:EnableWindowsTargeting=true）——"
                + " 单独 dotnet test 一个 net8.0 测试工程只会构建被引用工程的 net8.0 那一支。");

            return path;
        }

        /// <summary>
        /// 直接读 PE 元数据取导出类型，不加载程序集——net48 的那一份在 net8.0 进程里根本加载不了。
        /// 只取顶层 public 类型：嵌套类型的可见性由外层决定，重复计入只会让失配信息更难读。
        /// </summary>
        static string[] ExportedTypes(string assemblyPath)
        {
            using var stream = File.OpenRead(assemblyPath);
            using var pe = new PEReader(stream);
            MetadataReader metadata = pe.GetMetadataReader();

            return metadata.TypeDefinitions
                .Select(metadata.GetTypeDefinition)
                .Where(type => (type.Attributes & System.Reflection.TypeAttributes.VisibilityMask)
                               == System.Reflection.TypeAttributes.Public)
                .Select(type =>
                {
                    string ns = metadata.GetString(type.Namespace);
                    string name = metadata.GetString(type.Name);
                    return ns.Length == 0 ? name : ns + "." + name;
                })
                .OrderBy(x => x, StringComparer.Ordinal)
                .ToArray();
        }
    }
}
