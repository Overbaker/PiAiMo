// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 脚本编译相关（ReferenceAssemblis）
// 评价: 编译流程清晰
// 建议: 可增加缓存与错误汇总
using Microsoft.CodeAnalysis;
using System.Collections.Concurrent;
using System.IO;


namespace AiMo.Compile
{
    // 文件概述: 编译引用来源管理（系统 + Rhino 外部）。
    // 评价: 引用来源集中配置，便于复用。
    // 建议: 错误提示可改为日志回调，避免底层弹窗耦合。
    /// <summary>
    /// 管理编译所需的系统与外部程序集引用。
    /// </summary>
    public static class ReferenceAssemblis
    {
        // Roslyn 会频繁复用引用，缓存 DocumentationProvider 可以避免重复扫描 XML 文档文件。
        /// <summary>
        /// XML 文档提供者缓存。按**绝对路径**为键,故不会让请求之间互相串味;
        /// 但在常驻进程里它会随见过的程序集路径无限增长,而每个 provider 都握着一份解析过的 XML。
        /// 因此设容量上限:超限时整体清空而非逐条淘汰 —— 这些 provider 只是加速器,
        /// 丢掉的唯一代价是下次重新解析一遍 XML,不值得为它维护一套 LRU。
        /// </summary>
        const int DocumentationProviderCapacity = 512;

        static readonly ConcurrentDictionary<string, DocumentationProvider> DocumentationProviders = new(StringComparer.OrdinalIgnoreCase);

        /// <summary>
        /// 按**本次调用**的宿主上下文取引用集。先前这里读的是进程级静态 <c>ExternalRhinoAssembles</c>,
        /// 于是并发请求会互相覆盖对方的宿主引用集 —— 编译通过、装载出错,而错因指向别处。
        /// </summary>
        public static MetadataReference[] GetDefaultAssemblies(CompilationContext context)
        {
            ArgumentNullException.ThrowIfNull(context);

            HashSet<MetadataReference> assemblies = new HashSet<MetadataReference>();
            assemblies.UnionWith(context.HostAssemblyPaths.Select(CreateMetadataReference));
            // 核心 BCL 引用走**全仓唯一来源**(SkillCompilationReferences),不在这里另起一套 ——
            // 两处各自实现正是上一次退化的成因:那边已按当前运行时取引用,这里却还在按注册表找 net48 的
            // mscorlib,与 net8 的 RhinoCommon 混编 → CS0012(2026-07-26 e2e 实测)。
            // 这里额外套 CreateMetadataReference 是为了带上 XML 文档(编辑器签名帮助需要)。
            // 核心 BCL:**优先用宿主上报的那一份**。回落到编译方自己进程的底座只在宿主没报时发生,
            // 且由 CompilationContext.CoreReferenceSource 记录下来 —— 调用方据它决定记诊断还是直接失败。
            // 从前这里恒用编译方自己的底座:给 Rhino 8 编时碰巧同代所以能用,给 Rhino 7 编就是错的。
            assemblies.UnionWith(context.CoreReferenceSource == CoreReferenceSource.Host
                ? context.HostCoreAssemblyPaths.Select(CreateMetadataReference)
                : RuntimeCoreReferences.Value);
            return assemblies.ToArray();
        }

        /// <summary>
        /// 将程序集路径转换为 Roslyn MetadataReference。
        /// </summary>
        public static MetadataReference CreateMetadataReference(string path)
        {
            return MetadataReference.CreateFromFile(path, MetadataReferenceProperties.Assembly, GetDocumentationProvider(path));
        }

        static DocumentationProvider GetDocumentationProvider(string assemblyPath)
        {
            if (DocumentationProviders.Count >= DocumentationProviderCapacity)
            {
                DocumentationProviders.Clear();
            }
            return DocumentationProviders.GetOrAdd(assemblyPath, static path =>
            {
                string? documentationPath = GetDocumentationFilePath(path);
                if (string.IsNullOrEmpty(documentationPath))
                {
                    return DocumentationProvider.Default;
                }

                return XmlDocumentationProvider.CreateFromFile(documentationPath);
            });
        }

        static string? GetDocumentationFilePath(string assemblyPath)
        {
            string sameDirectoryXmlPath = Path.ChangeExtension(assemblyPath, ".xml");
            if (File.Exists(sameDirectoryXmlPath))
            {
                return sameDirectoryXmlPath;
            }

            return null;
        }


        /// <summary>
        /// 当前运行时(Rhino 8 = .NET 8)的核心 BCL 引用。脚本要加载进这个运行时,故编译期必须同源。
        /// **只建一次**:TPA 有约两百个程序集,而 `CreateFromFile` 会把每个 PE 读进本机内存 ——
        /// 从前只有十来个 net48 程序集时无所谓,现在每 new 一个 compiler 就重读一遍是实打实的启动与内存开销。
        /// 用 Lazy 而非 static readonly:路径解析要做文件 I/O,放在类型初始化里一旦抛出就变成
        /// TypeInitializationException,把真正的错因盖掉。
        /// </summary>
        static readonly Lazy<MetadataReference[]> RuntimeCoreReferences = new(() =>
            AiMo.Compile.Compilation.SkillCompilationReferences.RuntimeCorePaths()
                .Select(CreateMetadataReference)
                .ToArray());
    }
}
