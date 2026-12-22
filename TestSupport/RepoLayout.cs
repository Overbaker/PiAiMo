// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace AiMo.TestSupport
{
    /// <summary>
    /// 仓内工程的**逻辑名**。守卫测试一律用它指代工程,不写目录字面量。
    ///
    /// 存在的理由:工程改名时,写死目录名的守卫会**整批变红**,而它们全是源码扫描型守卫
    /// (读文件路径),不是行为测试 —— 变红时无从区分「守卫该改」与「代码改错了」,
    /// 而那恰恰是改造期间唯一的判别能力。逻辑名把这批改动收敛到 <see cref="Layout"/> 一张表。
    /// </summary>
    public enum RepoProject
    {
        Contracts,
        Runtime,
        Editor,
        Rhino,
        Grasshopper,
        Launcher,
        Setup,
        Router,
        RouterCore,
        RouterDispatch,
        RouterNamedPipes,
        GhArchive,
        Canvas,
        Operations,
        HostRuntime,
        Core,
        CompileService,

        ContractsTests,
        ConcurrencyTests,
        GhArchiveTests,
        RouterTests,
        RuntimeTests,

        /// <summary>分发目录,不是工程。<see cref="RepoLayout.ProjectFile"/> 对它抛。</summary>
        Output,
    }

    /// <summary>
    /// 仓库布局的唯一来源:仓根 + 逻辑名到目录/工程名/程序集名的映射。
    ///
    /// **改名时只改 <see cref="Layout"/>**。任何守卫测试都不应再出现工程目录字面量 ——
    /// 该约束由 <c>RepoLayoutGuardTests</c> 机检。
    /// </summary>
    public static class RepoLayout
    {
        sealed class Entry
        {
            public Entry(string directory, string? projectFileName = null, string? assemblyName = null)
            {
                Directory = directory;
                ProjectFileName = projectFileName;
                AssemblyName = assemblyName ?? projectFileName ?? directory;
            }

            public string Directory { get; }

            /// <summary>不含扩展名。null 表示该条目不是工程。</summary>
            public string? ProjectFileName { get; }

            public string AssemblyName { get; }
        }

        /// <summary>
        /// 目录名与工程文件名当前处处相同,但**分开表达** —— 两者在 MSBuild 里本就是两件事,
        /// 合成一个字段会让「只改目录不改工程名」这类中间态无法表达。
        /// 程序集名同理:<see cref="RepoProject.Rhino"/> 的产物一直叫 <c>AiMo3D</c>。
        /// </summary>
        static readonly IReadOnlyDictionary<RepoProject, Entry> Layout =
            new Dictionary<RepoProject, Entry>
            {
                [RepoProject.Contracts] = new Entry("AiMo.Common", "AiMo.Common"),
                [RepoProject.Runtime] = new Entry("AiMo.Compile", "AiMo.Compile"),
                [RepoProject.Editor] = new Entry("AiMo.Editor", "AiMo.Editor"),
                [RepoProject.Rhino] = new Entry("AiMo.Rhino", "AiMo.Rhino", "AiMo.Rhino"),
                [RepoProject.Grasshopper] = new Entry("AiMo.Grasshopper", "AiMo.Grasshopper", "AiMo.Grasshopper"),
                [RepoProject.Launcher] = new Entry("AiMo.Launcher", "AiMo.Launcher"),
                [RepoProject.Setup] = new Entry("AiMo.Setup", "AiMo.Setup"),
                [RepoProject.Router] = new Entry("AiMo.Router", "AiMo.Router"),
                [RepoProject.RouterCore] = new Entry("AiMo.Router.Core", "AiMo.Router.Core"),
                [RepoProject.RouterDispatch] = new Entry("AiMo.Router.Dispatch", "AiMo.Router.Dispatch"),
                [RepoProject.RouterNamedPipes] = new Entry("AiMo.Router.NamedPipes", "AiMo.Router.NamedPipes"),
                [RepoProject.GhArchive] = new Entry("AiMo.GhArchive", "AiMo.GhArchive"),
                [RepoProject.Canvas] = new Entry("AiMo.Canvas", "AiMo.Canvas"),
                [RepoProject.Operations] = new Entry("AiMo.Operations", "AiMo.Operations"),
                [RepoProject.HostRuntime] = new Entry("AiMo.Host.Runtime", "AiMo.Host.Runtime"),
                [RepoProject.Core] = new Entry("AiMo.Core", "AiMo.Core"),
                [RepoProject.CompileService] = new Entry("AiMo.Compile.Service", "AiMo.Compile.Service", "AiMo.Compile.Service"),
                [RepoProject.ContractsTests] = new Entry("AiMo.Common.Tests", "AiMo.Common.Tests"),
                [RepoProject.ConcurrencyTests] = new Entry("AiMo.Concurrency.Tests", "AiMo.Concurrency.Tests"),
                [RepoProject.GhArchiveTests] = new Entry("AiMo.GhArchive.Tests", "AiMo.GhArchive.Tests"),
                [RepoProject.RouterTests] = new Entry("AiMo.Router.Tests", "AiMo.Router.Tests"),
                [RepoProject.RuntimeTests] = new Entry("AiMo.Compile.Tests", "AiMo.Compile.Tests"),
                [RepoProject.Output] = new Entry("AiMoOutput"),
            };

        static readonly string RepoRootPath = FindRepoRoot();

        /// <summary>仓根绝对路径。判据是 <c>AiMo.sln</c> 的存在,与各测试工程原先的写法一致。</summary>
        public static string Root => RepoRootPath;

        public static string DirectoryName(RepoProject project) => Get(project).Directory;

        /// <summary>工程文件名(不含扩展名)。非工程条目抛。</summary>
        public static string ProjectName(RepoProject project) =>
            Get(project).ProjectFileName
            ?? throw new InvalidOperationException($"{project} is not a project.");

        /// <summary>程序集名。<see cref="RepoProject.Rhino"/> 与工程名不同,故必须单独取。</summary>
        public static string AssemblyName(RepoProject project) => Get(project).AssemblyName;

        public static string DirectoryOf(RepoProject project) =>
            Path.Combine(RepoRootPath, Get(project).Directory);

        public static string ProjectFile(RepoProject project) =>
            Path.Combine(DirectoryOf(project), ProjectName(project) + ".csproj");

        /// <summary>工程目录下的路径。<paramref name="segments"/> 逐段传入,不要自己拼分隔符。</summary>
        public static string PathOf(RepoProject project, params string[] segments)
        {
            string[] parts = new string[segments.Length + 1];
            parts[0] = DirectoryOf(project);
            Array.Copy(segments, 0, parts, 1, segments.Length);
            return Path.Combine(parts);
        }

        /// <summary>
        /// 相对仓根的工程文件路径,**恒用正斜杠**。
        ///
        /// 依赖图遍历用它当 visited 键与递归入参:Windows 上 <c>GetRelativePath</c> 给反斜杠,
        /// 键就会因平台而异,同一个工程被走两遍而断言仍"绿"。
        /// </summary>
        public static string RelativeProjectFile(RepoProject project) =>
            $"{DirectoryName(project)}/{ProjectName(project)}.csproj";

        /// <summary>相对仓根的工程内路径,恒用正斜杠。理由同 <see cref="RelativeProjectFile"/>。</summary>
        public static string RelativePathOf(RepoProject project, params string[] segments) =>
            string.Join('/', new[] { DirectoryName(project) }.Concat(segments));

        /// <summary>仓根下的路径,用于跨工程或非工程位置。</summary>
        public static string RootPath(params string[] segments)
        {
            string[] parts = new string[segments.Length + 1];
            parts[0] = RepoRootPath;
            Array.Copy(segments, 0, parts, 1, segments.Length);
            return Path.Combine(parts);
        }

        /// <summary>
        /// 解析**逻辑路径**:首段是 <see cref="RepoProject"/> 的名字,其余是工程内路径。
        /// 例如 <c>"Rhino/Pipeline/PipeServer.cs"</c> → <c>&lt;仓根&gt;/AiMo.Rhino/Pipeline/PipeServer.cs</c>。
        ///
        /// 为什么要有这条而不是一律用 <see cref="PathOf"/>:守卫大量使用 <c>[InlineData]</c>,
        /// 而特性参数必须是**编译期常量** —— 逻辑路径让这些常量继续是常量,
        /// 同时把物理目录名从测试源码里彻底赶走。
        /// </summary>
        public static string Resolve(string logicalPath) =>
            Path.Combine(Root, ToPhysical(logicalPath).Replace('/', Path.DirectorySeparatorChar));

        /// <summary>
        /// 逻辑路径的物理**相对**形式,恒用正斜杠。
        ///
        /// 首段**不是** <see cref="RepoProject"/> 名字时原样透传 —— 同一个解析器还要读
        /// <c>openspec/…</c>、<c>docs/…</c> 这类非工程路径,一律抛会把它们一起判死。
        /// 拼错工程名的代价因此是「文件不存在」而不是「解析失败」,而调用方本来就断言文件存在。
        /// </summary>
        public static string ToPhysical(string logicalPath)
        {
            int slash = logicalPath.IndexOf('/');
            string head = slash < 0 ? logicalPath : logicalPath.Substring(0, slash);
            if (!Enum.TryParse(head, ignoreCase: false, out RepoProject project)) return logicalPath;

            string tail = slash < 0 ? "" : logicalPath.Substring(slash);
            return DirectoryName(project) + tail;
        }

        /// <summary>
        /// 工程的生产源码文件。**不维护文件清单** —— 清单必然漂移,新文件会被静默漏扫。
        /// 目录不存在时返回空集(改名过程中的中间态不该让守卫崩掉,应让断言自己说话)。
        /// </summary>
        public static IEnumerable<string> ProductionSources(RepoProject project)
        {
            string root = DirectoryOf(project);
            if (!Directory.Exists(root)) yield break;

            foreach (string path in Directory.EnumerateFiles(root, "*.cs", SearchOption.AllDirectories))
            {
                if (!IsBuildOutput(path.Substring(root.Length))) yield return path;
            }
        }

        /// <summary>
        /// 仓内源码文件，供「全仓恰好一处」这类扫描型守卫使用。
        ///
        /// 必须排除 <c>.aimo-build/</c>：发布构建会在那里留下**整份源码副本**
        /// （`releases/source-build-*/source/`）。它是 gitignore 的脚手架，不是仓内源码，
        /// 但对 <see cref="Directory.EnumerateFiles"/> 与真源码毫无区别 —— 于是任何跑过一次
        /// 发布构建的机器上，这批守卫会**恒红**。恒红的守卫和没有守卫一样：变红时无从区分
        /// 「代码改错了」与「这台机器构建过」。
        /// </summary>
        public static IEnumerable<string> RepositorySources(string searchPattern = "*.cs")
        {
            foreach (string path in Directory.EnumerateFiles(RepoRootPath, searchPattern, SearchOption.AllDirectories))
            {
                if (!IsBuildOutput(path.Substring(RepoRootPath.Length))) yield return path;
            }
        }

        static bool IsBuildOutput(string relativePath)
        {
            char separator = Path.DirectorySeparatorChar;
            return relativePath.Contains($"{separator}obj{separator}")
                || relativePath.Contains($"{separator}bin{separator}")
                || relativePath.Contains($"{separator}.aimo-build{separator}")
                || relativePath.StartsWith($"{separator}.aimo-build{separator}", StringComparison.Ordinal);
        }

        static Entry Get(RepoProject project) =>
            Layout.TryGetValue(project, out Entry? entry)
                ? entry
                : throw new InvalidOperationException($"No layout entry for {project}.");

        static string FindRepoRoot()
        {
            var directory = new DirectoryInfo(AppContext.BaseDirectory);
            while (directory != null && !File.Exists(Path.Combine(directory.FullName, "AiMo.sln")))
            {
                directory = directory.Parent;
            }
            return directory?.FullName
                ?? throw new InvalidOperationException("Cannot locate repository root (AiMo.sln).");
        }
    }
}
