// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Execution;

namespace AiMo.Rhino.Pipeline
{
    /// <summary>
    /// 目标文档来源抽象。真机适配器扫描 <c>RhinoDoc.OpenDocuments()</c> 判定;测试注入假实现。
    /// 纯逻辑解析器只经此接口触达文档集合,故无任何 RhinoCommon 类型依赖,可 source-link 进 net8 测试工程。
    /// </summary>
    public interface IRhinoDocumentSource
    {
        /// <summary>指定 <paramref name="documentId"/> 的 Rhino 文档当前是否处于打开状态。</summary>
        bool IsOpen(Guid documentId);
    }

    /// <summary>单次目标文档解析/复核的结果状态。</summary>
    public enum RhinoDocumentResolutionStatus
    {
        /// <summary>命中请求捕获的目标文档。</summary>
        Resolved,

        /// <summary>请求未指定目标文档。会话必有目标,故这只可能是畸形请求 —— 明确失败,**禁止静默落 ActiveDoc**。</summary>
        TargetNotSpecified,

        /// <summary>捕获阶段:请求指定了目标文档,但其当前未打开。</summary>
        TargetDocumentNotFound,

        /// <summary>执行阶段:已捕获的目标文档在运行期不再打开(被关闭/切换的漂移)。</summary>
        TargetChanged,
    }

    /// <summary>解析结果:状态 + 命中的文档 Id(失败恒为 <see cref="Guid.Empty"/>)。</summary>
    public readonly struct RhinoDocumentResolution
    {
        public RhinoDocumentResolution(RhinoDocumentResolutionStatus status, Guid documentId)
        {
            Status = status;
            DocumentId = documentId;
        }

        public RhinoDocumentResolutionStatus Status { get; }

        public Guid DocumentId { get; }

        /// <summary>
        /// 调用方取文档的唯一闸门。**同时要求 DocumentId 非空**:构造函数是公开的,
        /// 单看 Status 会让 `Resolved + Guid.Empty` 这种畸形结果通过闸门,进而让调用方拿着空 id 去找文档。
        /// </summary>
        public bool IsResolved => Status == RhinoDocumentResolutionStatus.Resolved && DocumentId != Guid.Empty;

        /// <summary>映射到稳定 <see cref="SkillErrorCodes"/>;<see cref="RhinoDocumentResolutionStatus.Resolved"/> 返回空串。</summary>
        public string ToErrorCode()
        {
            switch (Status)
            {
                case RhinoDocumentResolutionStatus.Resolved:
                    return "";
                case RhinoDocumentResolutionStatus.TargetDocumentNotFound:
                    return SkillErrorCodes.TargetDocumentNotFound;
                case RhinoDocumentResolutionStatus.TargetChanged:
                    return SkillErrorCodes.TargetChanged;
                case RhinoDocumentResolutionStatus.TargetNotSpecified:
                default:
                    return SkillErrorCodes.TargetInfoMissing;
            }
        }
    }

    /// <summary>建会话时目标文档从哪来。</summary>
    public enum RhinoSessionTargetSource
    {
        /// <summary>请求给了文档 id,按 id 精确解析。</summary>
        RequestedId,

        /// <summary>请求给了文档名,按名解析;重名 fail-closed。</summary>
        RequestedName,

        /// <summary>
        /// 请求没给任何选择器,捕获当前活动文档。
        ///
        /// 这是**唯一**允许读活动文档的情形:用户发起会话时的意图就是"对我正看着的这个工作"。
        /// 它与被删掉的「每次执行重新猜目标」是两回事 —— 那个既不告诉调用方,也每次都可能换一个。
        /// </summary>
        FocusedDocument,
    }

    /// <summary>
    /// 纯逻辑目标文档解析器(task 3.3)。按 v2 <c>RhinoDocumentId</c> 捕获并校验目标文档,
    /// **绝不回落 ActiveDoc** —— 捕获的目标必须命中,否则明确失败。两段式:
    /// <see cref="Capture"/> 在 AcquiringTarget 阶段解析请求 id;<see cref="Revalidate"/> 在 Running 前复核
    /// 已捕获文档仍打开(运行中被关闭/切换报 <see cref="RhinoDocumentResolutionStatus.TargetChanged"/>)。
    /// 无 RhinoCommon 依赖,可 source-link 单测。
    /// </summary>
    public static class RhinoDocumentResolver
    {
        /// <summary>
        /// 建会话时该按什么选目标。**纯判定**,与 RhinoCommon 无关,故可在无 Rhino 的机器上真测 ——
        /// 而"请求指定了文档却被静默换成活动文档"这类缺陷,恰恰只会出在这个判定上。
        ///
        /// id 优先于名字:id 是精确的,名字可能重复。两者都没有才轮到活动文档。
        /// </summary>
        public static RhinoSessionTargetSource ChooseSessionTarget(Guid requestedDocumentId, string requestedDocumentName)
        {
            if (requestedDocumentId != Guid.Empty)
            {
                return RhinoSessionTargetSource.RequestedId;
            }
            if (!string.IsNullOrWhiteSpace(requestedDocumentName))
            {
                return RhinoSessionTargetSource.RequestedName;
            }
            return RhinoSessionTargetSource.FocusedDocument;
        }

        /// <summary>
        /// 捕获阶段解析请求文档:<see cref="Guid.Empty"/> → <see cref="RhinoDocumentResolutionStatus.TargetNotSpecified"/>;
        /// 已打开 → <see cref="RhinoDocumentResolutionStatus.Resolved"/>;否则 → <see cref="RhinoDocumentResolutionStatus.TargetDocumentNotFound"/>。
        /// 命中时返回的文档 Id **恒等于**请求 id(不会漂移到其它打开文档)。
        /// </summary>
        public static RhinoDocumentResolution Capture(Guid requestedDocumentId, IRhinoDocumentSource source)
        {
            if (source == null)
            {
                throw new ArgumentNullException(nameof(source));
            }
            if (requestedDocumentId == Guid.Empty)
            {
                return new RhinoDocumentResolution(RhinoDocumentResolutionStatus.TargetNotSpecified, Guid.Empty);
            }
            return source.IsOpen(requestedDocumentId)
                ? new RhinoDocumentResolution(RhinoDocumentResolutionStatus.Resolved, requestedDocumentId)
                : new RhinoDocumentResolution(RhinoDocumentResolutionStatus.TargetDocumentNotFound, Guid.Empty);
        }

        /// <summary>
        /// 执行前复核已捕获文档仍打开:仍打开 → <see cref="RhinoDocumentResolutionStatus.Resolved"/>;
        /// 已不打开 → <see cref="RhinoDocumentResolutionStatus.TargetChanged"/>(运行中漂移,拒绝而非回落 ActiveDoc)。
        /// </summary>
        public static RhinoDocumentResolution Revalidate(Guid capturedDocumentId, IRhinoDocumentSource source)
        {
            if (source == null)
            {
                throw new ArgumentNullException(nameof(source));
            }
            if (capturedDocumentId == Guid.Empty)
            {
                return new RhinoDocumentResolution(RhinoDocumentResolutionStatus.TargetNotSpecified, Guid.Empty);
            }
            return source.IsOpen(capturedDocumentId)
                ? new RhinoDocumentResolution(RhinoDocumentResolutionStatus.Resolved, capturedDocumentId)
                : new RhinoDocumentResolution(RhinoDocumentResolutionStatus.TargetChanged, Guid.Empty);
        }
    }
}
