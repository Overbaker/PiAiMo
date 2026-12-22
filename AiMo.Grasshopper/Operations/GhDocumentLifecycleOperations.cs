// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Grasshopper;
using Grasshopper.Kernel;
using System;
using System.Linq;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>
    /// GH 文档生命周期(3 条):打开、保存(带可选路径 = 另存为)、关闭。新建已由 <c>gh_create_document</c> 覆盖。
    ///
    /// host-integration 9.4:<c>gh_save_document</c> 与 <c>gh_save_document_as</c> 合成 <c>gh_save_document@1.1.0</c>,
    /// 一条带可选 <c>Path</c> —— 缺省 = 原地保存(从未保存过即 <c>DocumentSaveAsRequired</c>),给出 = 写到该路径并改指向它。
    ///
    /// **与 Rhino 侧那四条最重要的差别:GH 是多文档的,所以 open 不会换掉会话目标。**
    /// Rhino for Windows 单文档,`open_document` 一旦成功、会话捕获的目标就没了,下一次执行会正确地判为漂移;
    /// 这里则是**又多了一份**,会话仍然指着原来那份画布。因此这几条的结果都回报**被操作的那份文档**的 id,
    /// 而不是"当前文档" —— GH 里"当前"这个词本身就是歧义的。
    /// </summary>
    sealed class GhDocumentLifecycleOperations : OperationGroup<GhOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.GhDocument;

        public sealed class OpenParameters
        {
            /// <summary>.gh 或 .ghx 的绝对路径。</summary>
            public string Path { get; set; } = "";
        }

        public sealed class SaveParameters
        {
            /// <summary>
            /// Optional. Empty = save in place to the definition's own file (a never-saved definition is refused with
            /// <c>DocumentSaveAsRequired</c>). Absolute .gh/.ghx path = write there and repoint the definition to it
            /// (the former <c>gh_save_document_as</c>). Remote callers never pass a device path: the Connector binds a
            /// managed output.
            /// </summary>
            public string Path { get; set; } = "";
        }

        public sealed class CloseParameters
        {
            /// <summary>要关闭的画布 id。**不给默认值**:默认关掉会话目标等于让 run 自己抽掉脚下的地板。</summary>
            public string DocumentId { get; set; } = "";
        }

        public sealed class GhDocumentResult
        {
            /// <summary>被操作的那份画布的 id。**不是"当前文档"** —— GH 多文档下没有无歧义的"当前"。</summary>
            public Guid DocumentId { get; set; }

            public string DisplayName { get; set; } = "";

            public string FilePath { get; set; } = "";

            public bool Modified { get; set; }

            /// <summary>操作完成后 GH 里一共有几份画布。open/close 之后调用方据此确认确实增减了。</summary>
            public int OpenDocumentCount { get; set; }
        }

        protected override void Register()
        {
            Add<OpenParameters, GhDocumentResult>(
                "gh_open_document", "1.0.0", OperationMutability.Mutating,
                (context, parameters) => OpenFromPath(parameters.Path));

            Add<SaveParameters, GhDocumentResult>(
                "gh_save_document", "1.1.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    GH_Document document = context.Document;
                    if (string.IsNullOrWhiteSpace(parameters.Path))
                    {
                        DocumentLifecyclePolicy.RequireSavedBefore(
                            document.FilePath, "gh_save_document", "definition");
                        SaveTo(document, document.FilePath);
                        return Describe(document);
                    }

                    string path = DocumentLifecyclePolicy.RequireAbsolutePath(
                        parameters.Path, nameof(parameters.Path));
                    SaveTo(document, path);
                    return Describe(document);
                });

            Add<CloseParameters, GhDocumentResult>(
                "gh_close_document", "1.0.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    Guid id = ParseDocumentId(parameters.DocumentId);

                    // 关掉正在执行本 run 的那份画布,等于让 run 抽掉自己脚下的地板 ——
                    // 之后的报告要往哪份文档上落、租约归谁释放,都没有答案。明确拒绝。
                    if (id == context.Document.DocumentID)
                    {
                        throw new InvalidOperationException(
                            "Refusing to close the document this run is executing against.");
                    }

                    GH_Document target = Instances.DocumentServer.FirstOrDefault(d => d != null && d.DocumentID == id)
                        ?? throw new InvalidOperationException("No open Grasshopper document with id " + id);

                    // 有未保存改动就不替调用方决定丢弃 —— 与 Rhino 侧同一条规矩:
                    // 静默毁掉工作、报告却写着"成功",是最坏的默认值。
                    DocumentLifecyclePolicy.RequireNoUnsavedChanges(
                        target.IsModified,
                        "That definition has unsaved changes; save it before closing.");

                    GhDocumentResult result = Describe(target);
                    Instances.DocumentServer.RemoveDocument(target);
                    result.OpenDocumentCount = Instances.DocumentServer.DocumentCount;
                    return result;
                });
        }

        /// <summary>
        /// Shared by <c>gh_open_document</c> (GhDocument scope) and <c>gh_open_document_path</c> (Host scope, for a
        /// Grasshopper with no definition open yet): the same open, identity and registration rules.
        /// </summary>
        internal static GhDocumentResult OpenFromPath(string rawPath)
        {
            string path = DocumentLifecyclePolicy.RequireExistingFile(rawPath, nameof(OpenParameters.Path));

            var io = new GH_DocumentIO();
            if (!io.Open(path))
            {
                throw new InvalidOperationException("Grasshopper refused to open: " + path);
            }

            GH_Document opened = io.Document
                ?? throw new InvalidOperationException("Grasshopper opened nothing: " + path);

            try
            {
                AiMo.Host.Runtime.GhRuntimeIdentityPolicy.RequireNotOpen(opened.DocumentID,
                    Instances.DocumentServer.ToArray().Select(d => d.DocumentID));
            }
            catch (ArgumentException ex)
            {
                // Dispose only the detached copy. Runtime registration identity prevents
                // its removal callbacks from unregistering the surviving original.
                opened.Dispose();
                throw new OperationBindingException(ex.Message, ex);
            }

            // 不挂进 DocumentServer 的话它只是一个内存里的对象:编辑器看不见它,
            // 发现列不出它,后续请求也没法按 id 找到它。
            // 用单参重载:两参的那个在编译期引用程序集里是 `AddDocument(string, bool)`,
            // 传 GH_Document 会静默匹配错。
            int before = Instances.DocumentServer.DocumentCount;
            Instances.DocumentServer.AddDocument(opened);

            // Also verify addition; count alone cannot detect duplicate persisted IDs.
            if (Instances.DocumentServer.DocumentCount <= before)
            {
                throw new InvalidOperationException(
                    "Grasshopper did not add that definition; its DocumentID " + opened.DocumentID +
                    " is already open, so the two could not be told apart. Close the open one first.");
            }

            // **刻意不开解算,也不挂画布**:打开不等于运行。那份定义里可能有会写 Rhino 文档的组件,
            // 而调用方多半只是想读一眼。开解算的责任在解算的那一方 —— `gh_run_solution` 与代码 lane
            // 都会在解算前调 `GhDocumentActivation.EnableForSolving`;改图算子统一经 `EnableThenNewSolution`(host-integration 5.1)。
            return Describe(opened);
        }

        /// <summary>
        /// 落盘走 <see cref="GH_DocumentIO.SaveQuiet"/>:带对话框的那个变体会在 run 等待时占住 UI 线程,
        /// 那就是一次挂死。保存成功后把路径写回文档,否则紧接着的 <c>gh_save_document</c> 仍会说"从未保存过"
        /// (Rhino 侧的 `SaveAs` 正是栽在这一点上)。
        /// </summary>
        static void SaveTo(GH_Document document, string path)
        {
            var io = new GH_DocumentIO(document);
            if (!io.SaveQuiet(path))
            {
                throw new InvalidOperationException("Grasshopper refused to save: " + path);
            }
            document.FilePath = path;

            // `SaveQuiet` 不清脏标记(真机实测:存完 DisplayName 仍带 `*`)。不清的话
            // `gh_close_document` 会拒绝关一份刚刚存过的画布 —— 那条"有未保存改动就不关"的规矩
            // 本身是对的,错的是这里没把已保存这件事记下来。
            document.IsModified = false;
        }

        static GhDocumentResult Describe(GH_Document document)
        {
            if (document == null) throw new InvalidOperationException("No Grasshopper document.");

            return new GhDocumentResult
            {
                DocumentId = document.DocumentID,
                DisplayName = document.DisplayName ?? "",
                FilePath = document.FilePath ?? "",
                Modified = document.IsModified,
                OpenDocumentCount = Instances.DocumentServer.DocumentCount,
            };
        }

        static Guid ParseDocumentId(string value)
        {
            if (!Guid.TryParse((value ?? "").Trim(), out Guid id) || id == Guid.Empty)
            {
                throw new InvalidOperationException("DocumentId is required and must be a GUID.");
            }
            return id;
        }
    }
}
