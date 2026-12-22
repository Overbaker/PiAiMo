// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Collections.Immutable;
using System.IO;

namespace AiMo.Compile
{
    /// <summary>
    /// 一次编译面对的**宿主**。存在的理由是一个并发正确性缺陷:
    /// 这些值原先是进程级可变静态,由每次握手写入。一进程一调用时无害;常驻进程并发时,
    /// 请求 A 装入的引用集会被请求 B 覆盖,而 A 随后新建的编译器快照到的是 B 的引用集 ——
    /// **编译会通过,装载才出错**,错因指向完全错误的位置。
    ///
    /// 刻意只装「面对哪个宿主」,不装「编译什么」:目标类型与编译模式属于脚本,
    /// 由脚本自己带着。两者混在一个类型里会逼编辑器在还没打开任何脚本时就先编一个模式出来。
    /// </summary>
    public sealed record CompilationContext
    {
        public CompilationContext(
            string hostVersion,
            IEnumerable<string> hostAssemblyPaths,
            bool langInCN,
            IEnumerable<string>? hostCoreAssemblyPaths = null,
            AiMo.Common.Execution.HostRuntimeFlavor hostRuntime =
                AiMo.Common.Execution.HostRuntimeFlavor.Unknown)
        {
            HostVersion = hostVersion ?? "";
            HostAssemblyPaths = Normalize(hostAssemblyPaths);
            HostCoreAssemblyPaths = Normalize(hostCoreAssemblyPaths);
            HostRuntime = hostRuntime;
            LangInCN = langInCN;
        }

        /// <summary>宿主自报的版本。脚本属性据此标注,**不再**从全局快照 —— 那会取到上一个宿主的值。</summary>
        public string HostVersion { get; }

        /// <summary>宿主握手给出的引用集:全路径、确实存在、去重、序稳定。</summary>
        public ImmutableArray<string> HostAssemblyPaths { get; }

        /// <summary>
        /// 宿主那一代的**核心 BCL 引用集**。与 <see cref="HostAssemblyPaths"/> 分开:
        /// 后者是 RhinoCommon/Eto 这类宿主 SDK,前者是 mscorlib/System.Runtime 这类运行时底座。
        /// 空 = 宿主没报,见 <see cref="CoreReferenceSource"/>。
        /// </summary>
        public ImmutableArray<string> HostCoreAssemblyPaths { get; }

        /// <summary>宿主运行时代次。它进缓存键 —— 同一段代码给两代宿主编出的产物不可互换。</summary>
        public AiMo.Common.Execution.HostRuntimeFlavor HostRuntime { get; }

        /// <summary>
        /// 本次编译的核心引用集**来自谁**。
        ///
        /// 存在的理由是「回落不得静默」:编译方是 .NET 8 的 Router,拿自己的底座给 net8 宿主编译
        /// 是同代、可用;给 net48 宿主编就是错的。两种情形都必须**说出来** ——
        /// 前者进报告的 Warnings,后者由调用方以稳定错误码挡住。
        /// </summary>
        public CoreReferenceSource CoreReferenceSource => HostCoreAssemblyPaths.IsEmpty
            ? CoreReferenceSource.CompilerProcessFallback
            : CoreReferenceSource.Host;

        /// <summary>本次编译的语言,由调用方给定,不读进程全局语言标志。</summary>
        public bool LangInCN { get; }

        /// <summary>
        /// 规范化:剔除空值与不存在的文件、全路径化、按序数去重并排序。
        /// 排序是刻意的 —— 它让引用集参与缓存键时不受宿主枚举顺序影响。
        /// </summary>
        static ImmutableArray<string> Normalize(IEnumerable<string>? paths)
        {
            if (paths == null) return ImmutableArray<string>.Empty;

            return paths
                .Where(path => !string.IsNullOrWhiteSpace(path) && File.Exists(path))
                .Select(Path.GetFullPath)
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .OrderBy(path => path, StringComparer.OrdinalIgnoreCase)
                .ToImmutableArray();
        }
    }
}
