// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using AiMo.Common.Canvas;
using AiMo.Common.Operations;
using AiMo.Common.Transport;

namespace AiMo.GhArchive
{
    /// <summary>
    /// 离线归档操作的执行上下文。
    ///
    /// 与 GH / Rhino 侧的上下文形成对照：那边要冻住目标文档，这边**什么都不需要冻**——
    /// 离线路径不绑文档、不取租约、不碰 UI 线程，唯一的外部状态就是文件系统。
    /// 这也正是它归 <c>Host</c> scope 的原因。
    /// </summary>
    public sealed class GhArchiveOperationContext
    {
        public GhArchiveOperationContext(Guid runId, CancellationToken cancellation)
        {
            RunId = runId;
            Cancellation = cancellation;
        }

        public Guid RunId { get; }

        public CancellationToken Cancellation { get; }
    }

    /// <summary>
    /// 离线归档的两个 <c>Host</c> scope 操作（tasks 4.9、design F1）。
    ///
    /// **为什么是两个而不是一个**：检索天然分两跳。先用 <c>gh_scan_gh_folder</c> 扫一个目录拿回
    /// 一批廉价摘要（L0），判断"哪几份可能相关"；命中之后再用 <c>gh_read_gh_file</c> 取那一份的完整清单
    /// （L1+L2，含连线拓扑）。把它们合成一个操作，等于每次扫目录都要为几百份文件构建完整拓扑。
    ///
    /// **为什么必须拆成两个注册而不是一个操作两种参数**：<c>OperationHost</c> 要求请求 scope
    /// **恰好等于**注册 scope，而一个 <c>(name, version)</c> 只能挂一个 scope。
    /// </summary>
    public sealed class GhArchiveOperations : OperationGroup<GhArchiveOperationContext>
    {
        /// <summary>L0 摘要是用来一口气扫一整个目录的，预算给得比单文件小一个量级。</summary>
        public const int ScanBudgetBytes = 512 * 1024;

        public const int ReadBudgetBytes = 2 * 1024 * 1024;

        protected override TargetScopeSelector Scope => TargetScopeSelector.Host;

        protected override void Register()
        {
            Add<ReadGhFileParameters, GhAssetManifest>(
                "gh_read_gh_file", "1.0.0", OperationMutability.ReadOnly, ReadFile);

            // 1.1.0 (host-integration 9.1): Recursive became optional (omitted = top directory only).
            Add<ScanGhFolderParameters, GhAssetDigestPage>(
                "gh_scan_gh_folder", "1.1.0", OperationMutability.ReadOnly, ScanFolder);
        }

        // —— 参数 ——

        /// <summary>
        /// 路径规则实现成 <see cref="IValidatableParameters"/>，因而在**绑定阶段**就被拒绝，
        /// 错误码是 <c>InvalidOperationParameters</c> 而不是 <c>OperationExecutionFailed</c>。
        /// 放进 handler 里校验的话，"你传的路径不对"在报告里会变成"这个操作执行失败了"。
        /// </summary>
        public sealed class ReadGhFileParameters : IValidatableParameters
        {
            public string FilePath { get; set; } = "";

            public void Validate() => GhArchivePath.Validate(FilePath);
        }

        public sealed class ScanGhFolderParameters : IValidatableParameters
        {
            public string FolderPath { get; set; } = "";

            /// <summary>Scan subdirectories too. Omitted = top directory only (false).</summary>
            public bool? Recursive { get; set; }

            public void Validate() => GhArchivePath.ValidateFolder(FolderPath);
        }

        /// <summary>
        /// 🔴 F1 写的返回类型是裸的 <c>GhAssetDigest[]</c>，这里包了一层。
        /// 理由是 F4 同时要求"省略 + 精确计数，绝不静默截断"——**裸数组表达不出截断**：
        /// 调用方拿到 30 条摘要，无从知道目录里其实有 300 份。
        /// </summary>
        public sealed class GhAssetDigestPage
        {
            public GhAssetDigest[] Assets { get; set; } = Array.Empty<GhAssetDigest>();

            public int TotalCount { get; set; }

            public bool Truncated { get; set; }

            /// <summary>
            /// 读不动的文件（损坏、正在被写、权限不足）在这里列出来，**不是**从结果里悄悄消失。
            /// 少一份和读不了一份，对"这个目录里有什么"是两个完全不同的答案。
            /// </summary>
            public string[] UnreadableFiles { get; set; } = Array.Empty<string>();
        }

        // —— handler ——

        static GhAssetManifest ReadFile(GhArchiveOperationContext context, ReadGhFileParameters parameters)
        {
            context.Cancellation.ThrowIfCancellationRequested();

            GhAssetManifest manifest = GhAssetManifestBuilder.Build(parameters.FilePath);
            ClampManifest(manifest);
            return manifest;
        }

        static GhAssetDigestPage ScanFolder(GhArchiveOperationContext context, ScanGhFolderParameters parameters)
        {
            string folder = GhArchivePath.ValidateFolder(parameters.FolderPath);
            SearchOption depth = parameters.Recursive == true ? SearchOption.AllDirectories : SearchOption.TopDirectoryOnly;

            string[] files = EnumerateArchives(folder, depth, context.Cancellation);

            var digests = new List<GhAssetDigest>();
            var unreadable = new List<string>();

            foreach (string file in files)
            {
                // 一个目录可能有几百份文件，取消必须在**每一份之间**都能生效，
                // 否则"取消"要等到整轮扫完才被看见。
                context.Cancellation.ThrowIfCancellationRequested();

                try
                {
                    digests.Add(GhAssetDigestExporter.From(GhAssetManifestBuilder.Build(file)));
                }
                catch (Exception failure) when (failure is not OperationCanceledException)
                {
                    unreadable.Add(Path.GetFileName(file));
                }

                // 解析一份 .gh 是**不可中断**的同步调用(GH_IO 不接受令牌),
                // 所以取消的最坏延迟就是一份文件的解析时间。这里再查一次,
                // 好让取消在下一份开始之前就生效,而不是白跑完整轮。
                context.Cancellation.ThrowIfCancellationRequested();
            }

            return ClampPage(new GhAssetDigestPage
            {
                Assets = digests.ToArray(),
                TotalCount = digests.Count,
                UnreadableFiles = unreadable.ToArray(),
            });
        }

        /// <summary>
        /// 逐项推进的目录遍历。
        ///
        /// 此前这里是 <c>SelectMany(...).Distinct(...).OrderBy(...).ToArray()</c> ——
        /// **整棵树遍历完、排完序,才轮到循环里的第一次取消检查**。深目录上那段时间可以任意长,
        /// 期间取消与截止时间都不生效。把检查放到 <c>MoveNext</c> 两侧,取消才真的有粒度。
        ///
        /// 去重与 ordinal 排序的结果与原来逐字相同:去重键是序数比较的完整路径,
        /// 对一组互异字符串做序数排序只有一个答案。
        /// </summary>
        static string[] EnumerateArchives(string folder, SearchOption depth, CancellationToken cancellation)
        {
            var found = new List<string>();
            var seen = new HashSet<string>(StringComparer.Ordinal);

            foreach (string extension in GhArchivePath.AllowedExtensions)
            {
                using IEnumerator<string> walk =
                    Directory.EnumerateFiles(folder, "*" + extension, depth).GetEnumerator();

                while (true)
                {
                    cancellation.ThrowIfCancellationRequested();
                    if (!walk.MoveNext())
                    {
                        break;
                    }
                    cancellation.ThrowIfCancellationRequested();

                    if (seen.Add(walk.Current))
                    {
                        found.Add(walk.Current);
                    }
                }
            }

            found.Sort(StringComparer.Ordinal);
            return found.ToArray();
        }

        // —— 预算 ——

        /// <summary>
        /// 超预算时按 F4 的顺序裁：<c>Units</c> → <c>Wires</c> → <c>Objects</c>。
        /// ⛔ 每一步都要把**完整计数**留在结果里，否则调用方会把"因预算省略"读成"画布上本来就没有"。
        /// </summary>
        static void ClampManifest(GhAssetManifest manifest)
        {
            if (Measure(manifest) <= ReadBudgetBytes) return;

            manifest.Units = Array.Empty<GhUnit>();
            if (Measure(manifest) <= ReadBudgetBytes)
            {
                manifest.WireGraph.Truncated = true;
                return;
            }

            // 连线拓扑本身由纯核按同一条预算规则再裁一次，计数留在 WireGraphResult 里。
            WireGraphPayloadBudget.Clamp(manifest.WireGraph);
            manifest.WireGraph.Truncated = true;
        }

        static GhAssetDigestPage ClampPage(GhAssetDigestPage page)
        {
            if (Measure(page) <= ScanBudgetBytes) return page;

            // 摘要是等大的，按比例砍一次再逐条收敛即可；TotalCount 保持为**目录里实际读出的份数**。
            var kept = page.Assets.ToList();
            while (kept.Count > 0)
            {
                page.Assets = kept.ToArray();
                page.Truncated = true;
                if (Measure(page) <= ScanBudgetBytes) return page;

                kept.RemoveAt(kept.Count - 1);
            }

            page.Assets = Array.Empty<GhAssetDigest>();
            page.Truncated = true;
            return page;
        }

        static int Measure(object payload) => Encoding.UTF8.GetByteCount(ControlJson.Serialize(payload));
    }
}
