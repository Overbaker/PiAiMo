// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Targeting;
using Rhino;
using System;

namespace AiMo.Grasshopper.Pipeline
{
    /// <summary>
    /// GH lane 的 Rhino 文档来源。GH 的目标是画布 + 组件,但 <c>Bake</c> 落的是**Rhino** 文档,
    /// 所以这条 lane 同样需要一个被冻住的 Rhino 目标。
    ///
    /// 与 Rhino 侧 <c>RhinoDocumentSource</c> 同形,共用
    /// <see cref="RhinoDocumentIdentityMap.Shared"/> —— 两个插件在同一个 Rhino 进程里加载同一份
    /// 契约程序集,因此铸出的 id 互相认识,不会各说各话。
    /// </summary>
    sealed class GhRhinoDocumentSource
    {
        /// <summary>按会话身份查打开文档;未登记/已关闭/重号一律 null(绝不改找别的文档)。</summary>
        public RhinoDoc Find(Guid documentId)
        {
            if (!RhinoDocumentIdentityMap.Shared.TryGetRuntimeSerialNumber(documentId, out uint serial))
            {
                return null;
            }
            RhinoDoc match = null;
            foreach (RhinoDoc doc in RhinoDoc.OpenDocuments())
            {
                if (doc.RuntimeSerialNumber != serial) continue;
                // fail-closed:重号说明前提被破坏,宁可整条 run 失败也不按枚举顺序猜一个。
                if (match != null) return null;
                match = doc;
            }
            return match;
        }

        /// <summary>
        /// **AiMo.Grasshopper 里唯一允许读活动文档的地方**,且只在会话创建这一刻发生 ——
        /// 用户在此刻的意图就是「对我正看着的 Rhino 文档烘焙」。捕获后冻住,
        /// 此后每次解算按 id 复验:命中才跑,漂移即拒。
        /// 调用方须在 UI 线程执行。
        /// </summary>
        public Guid CaptureSessionTargetDocument(out RhinoDoc captured, global::Grasshopper.Kernel.GH_Document document = null)
        {
            captured = document == null ? RhinoDoc.ActiveDoc : GhDocumentAssociations.Resolve(document);
            return captured == null ? Guid.Empty : RhinoDocumentIdentityMap.Shared.IdFor(captured.RuntimeSerialNumber);
        }
    }
}
