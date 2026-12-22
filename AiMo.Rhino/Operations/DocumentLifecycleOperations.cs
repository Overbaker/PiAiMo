// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using Rhino;
using System;
using System.IO;
using System.Security.Cryptography;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// 文档生命周期(3 条):新建、打开、保存(带可选路径 = 另存为);另加只读的 <c>export_snapshot</c>(写一份副本,不改文档路径与保存状态)。
    ///
    /// host-integration 9.4:<c>save_document</c> 与 <c>save_document_as</c> 合成 <c>save_document@1.1.0</c>,
    /// 一条带可选 <c>Path</c> —— 缺省 = 原地保存(从未保存过即拒绝),给出 = 写到该路径并把文档改指向它。
    /// 与官方基线 <c>save_doc(path)</c> 同为「一条保存算子带路径」;分成两条时调用方要先知道文档是否保存过才选得对算子。
    ///
    /// **为什么必须是 typed operation 而不是让 agent 写 C# 调命令**:skill run 跑在一个 Rhino 命令内
    /// (`RhinoApp.InCommand == 1`),Rhino 不许命令里嵌套命令,于是脚本里 `RunScript("_-Open …")`
    /// **恒返回 False**。绕开它要挂 `RhinoApp.Idle` 延迟到本 run 结束之后 —— 那样这次执行既拿不到结果
    /// 也没有终态可言。所以这几件事只能走 RhinoCommon 的 API,并且只能由宿主侧代劳。
    ///
    /// **它们与其它操作有一处根本不同:会换掉会话的目标文档。** Rhino for Windows 是单文档的
    /// (实测 `_-New`/`_-Open` 都是替换而非新增),所以 new/open 成功之后,本会话捕获的那个文档就不在了,
    /// 该会话的下一次执行会以 `TargetDocumentNotFound` 失败 —— 这是正确行为(拒绝漂移),不是缺陷。
    /// 因此结果里**必须回报新文档的 id**:调用方据此发起下一次请求,而不必去猜或去重新发现。
    /// </summary>
    sealed class DocumentLifecycleOperations : OperationGroup<RhinoOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.RhinoDocument;

        public sealed class NewParameters
        {
            /// <summary>模板 .3dm 的绝对路径;留空用 Rhino 的默认模板。</summary>
            public string TemplatePath { get; set; } = "";
        }

        public sealed class OpenParameters
        {
            public string Path { get; set; } = "";
        }

        public sealed class SaveParameters
        {
            /// <summary>
            /// Optional. Empty = save in place to the document's own path (refused with a save-as hint when the document
            /// has never been saved). Absolute path = write there and repoint the document to it (the former
            /// <c>save_document_as</c>). Remote callers never pass a device path: the Connector binds a managed output.
            /// </summary>
            public string Path { get; set; } = "";
        }

        public sealed class SnapshotParameters
        {
            /// <summary>Newly allocated .3dm output; bound by the Connector as a managed output.</summary>
            public string Path { get; set; } = "";
        }

        /// <summary><c>export_snapshot</c> receipt: which document was copied and the exact bytes written.</summary>
        public sealed class SnapshotResult
        {
            public Guid DocumentId { get; set; }
            /// <summary>The open document's own path, unchanged by the export ("" when never saved).</summary>
            public string SourcePath { get; set; } = "";
            public bool SourceModified { get; set; }
            public int ObjectCount { get; set; }
            public long ByteLength { get; set; }
            public string ContentHash { get; set; } = "";
            public string Format { get; set; } = "3dm";
        }

        /// <summary>
        /// 三条操作共用一个结果形状:调用方关心的都是"现在是哪个文档、它在哪"。
        /// 分成几种结果类型只会让调用方为同一个问题写几段解析。
        /// </summary>
        public sealed class DocumentResult
        {
            /// <summary>操作完成后的当前文档 id。**下一次请求要用它做选择器。**</summary>
            public Guid DocumentId { get; set; }

            public string DocumentName { get; set; } = "";

            public string DocumentPath { get; set; } = "";

            /// <summary>该文档是否还有未保存改动。</summary>
            public bool Modified { get; set; }

            /// <summary>仅 <c>open_document</c>:该文件是否本来就是当前打开的那个。</summary>
            public bool WasAlreadyOpen { get; set; }
        }

        protected override void Register()
        {
            Add<NewParameters, DocumentResult>(
                "new_document", "1.0.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    string template = (parameters.TemplatePath ?? "").Trim();
                    if (template.Length > 0)
                    {
                        DocumentLifecyclePolicy.RequireExistingFile(template, nameof(parameters.TemplatePath));
                    }

                    // 未保存的改动会让 Create 弹保存提示,而 run 在等它、UI 线程被占住 —— 那就是一次挂死。
                    // 先明确拒绝,让调用方自己决定存还是弃(存走 save_document,弃走 discard 参数……
                    // 本轮不提供 discard:静默丢掉用户的改动不该由一个默认值决定)。
                    RequireUnmodified(context.Document, "new_document");

                    RhinoDoc created = RhinoDoc.Create(template.Length == 0 ? null : template)
                        ?? throw new InvalidOperationException("Rhino refused to create a document.");
                    return Describe(created);
                });

            Add<OpenParameters, DocumentResult>(
                "open_document", "1.0.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    string path = DocumentLifecyclePolicy.RequireExistingFile(
                        parameters.Path, nameof(parameters.Path));
                    RequireUnmodified(context.Document, "open_document");

                    RhinoDoc opened = RhinoDoc.Open(path, out bool wasAlreadyOpen)
                        ?? throw new InvalidOperationException("Rhino refused to open: " + path);

                    // Open 之后会话原来的目标已经换人,故这里读的是**打开出来的那个**文档,
                    // 而不是 context.Document —— 后者已经失效。
                    DocumentResult result = Describe(opened);
                    result.WasAlreadyOpen = wasAlreadyOpen;
                    return result;
                });

            Add<SaveParameters, DocumentResult>(
                "save_document", "1.1.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    if (string.IsNullOrWhiteSpace(parameters.Path))
                    {
                        // 从未保存过的文档没有路径,Save 会弹另存为对话框并占住 UI 线程。
                        // 明确要求带路径再存,而不是让调用方等一个它看不见的对话框。
                        DocumentLifecyclePolicy.RequireSavedBefore(
                            context.Document.Path, "save_document", "document");
                        if (!context.Document.Save())
                        {
                            throw new InvalidOperationException("Rhino refused to save: " + context.Document.Path);
                        }
                        return Describe(context.Document);
                    }

                    string path = DocumentLifecyclePolicy.RequireAbsolutePath(
                        parameters.Path, nameof(parameters.Path));

                    // **不用 `SaveAs`**:实测(2026-07-30 真机)它把文件写出去了,却**不把文档重新关联到那个路径**
                    // —— 于是紧接着的 `save_document` 仍报"从未保存过",另存为之后再保存这条最平常的链路是断的。
                    // `WriteFile` 加 `UpdateDocumentPath` 才是显式表达"这以后就是它的路径"。
                    var options = new global::Rhino.FileIO.FileWriteOptions { UpdateDocumentPath = true };
                    try
                    {
                        if (!context.Document.WriteFile(path, options))
                        {
                            throw new InvalidOperationException("Rhino refused to save as: " + path);
                        }
                    }
                    finally
                    {
                        options.Dispose();
                    }
                    return Describe(context.Document);
                });

            Add<SnapshotParameters, SnapshotResult>(
                "export_snapshot", "1.0.0", OperationMutability.ReadOnly, ExportSnapshot);
        }

        /// <summary>
        /// Read-only native copy of the target document (design canvas <c>snapshot</c> action, the Rhino
        /// counterpart of <c>gh_export_snapshot</c>). The output is a newly allocated managed path; the open
        /// document keeps its own path and saved state.
        /// </summary>
        static SnapshotResult ExportSnapshot(RhinoOperationContext context, SnapshotParameters parameters)
        {
            context.ThrowIfCancelled();
            RhinoDoc document = context.Document;
            // Read-only, so OperationHost does not check the generation; a snapshot is only evidence of the
            // version the caller chose when it names that version exactly.
            DocumentLifecyclePolicy.RequireExactGeneration(
                context.ExpectedGeneration, RhinoTargetGenerations.Current(document.RuntimeSerialNumber));
            string path = DocumentLifecyclePolicy.RequireAbsolutePath(parameters.Path, nameof(parameters.Path));
            if (!string.Equals(System.IO.Path.GetExtension(path), ".3dm", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("A native document snapshot requires a .3dm output.");
            if (File.Exists(path)) throw new IOException("Snapshot export never overwrites an existing file.");

            Guid documentId = RhinoDocumentIdentityMap.Shared.IdFor(document.RuntimeSerialNumber);
            string sourcePath = document.Path ?? "";
            bool modified = document.Modified;
            int objectCount = document.Objects.Count;

            // `UpdateDocumentPath = false` is the whole point: a copy must never repoint the open document to the
            // managed output (save_document with a Path sets it to true for exactly the opposite reason).
            var options = new global::Rhino.FileIO.FileWriteOptions
            {
                UpdateDocumentPath = false,
                SuppressDialogBoxes = true,
                SuppressAllInput = true,
            };
            try
            {
                if (!document.WriteFile(path, options))
                {
                    TryDelete(path);
                    throw new InvalidOperationException("Rhino refused to write the snapshot: " + path);
                }
            }
            finally
            {
                options.Dispose();
            }

            // Writing a copy must not look like a save. Restore the dirty flag if Rhino cleared it, and refuse a
            // result if the document was repointed anyway (that cannot be undone silently).
            if (document.Modified != modified) document.Modified = modified;
            if (!string.Equals(document.Path ?? "", sourcePath, StringComparison.Ordinal))
                throw new InvalidOperationException("Rhino repointed the document while writing a copy; the snapshot is not published.");

            context.ThrowIfCancelled();
            long length;
            string hash;
            using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var sha = SHA256.Create())
            {
                length = stream.Length;
                hash = "sha256:" + BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
            }
            if (length < 1)
            {
                TryDelete(path);
                throw new InvalidOperationException("Rhino wrote an empty snapshot.");
            }
            return new SnapshotResult
            {
                DocumentId = documentId,
                SourcePath = sourcePath,
                SourceModified = modified,
                ObjectCount = objectCount,
                ByteLength = length,
                ContentHash = hash,
            };
        }

        static void TryDelete(string path)
        {
            try { if (File.Exists(path)) File.Delete(path); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        static DocumentResult Describe(RhinoDoc document)
        {
            if (document == null) throw new InvalidOperationException("No Rhino document is open.");

            return new DocumentResult
            {
                DocumentId = RhinoDocumentIdentityMap.Shared.IdFor(document.RuntimeSerialNumber),
                DocumentName = document.Name ?? "",
                DocumentPath = document.Path ?? "",
                Modified = document.Modified,
            };
        }

        /// <summary>
        /// 未保存改动必须由调用方处置(规则见 <see cref="DocumentLifecyclePolicy.RequireNoUnsavedChanges"/>)。
        /// 这层只负责把操作名织进那句拒绝话 —— 两个调用点共用同一份措辞,不各写一遍。
        /// </summary>
        static void RequireUnmodified(RhinoDoc document, string operation) =>
            DocumentLifecyclePolicy.RequireNoUnsavedChanges(
                document != null && document.Modified,
                $"The current document has unsaved changes; save it or discard them before {operation}.");
    }
}
