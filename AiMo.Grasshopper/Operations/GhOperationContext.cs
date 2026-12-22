// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Grasshopper.Kernel;
using Rhino;
using System;
using System.Threading;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>
    /// 一次 GH typed operation 的执行上下文。与 Rhino 侧同形:**只暴露已解析的目标画布与 run 身份**,
    /// handler 拿不到会话、管道或报告构造器。
    /// </summary>
    public sealed class GhOperationContext
    {
        public GhOperationContext(
            GH_Document document, RhinoDoc rhinoDocument, Guid runId,
            OperationCatalog<GhOperationContext> catalog, CancellationToken cancellation)
        {
            Document = document;
            rhino = rhinoDocument;
            RunId = runId;
            Catalog = catalog;
            Cancellation = cancellation;
        }

        readonly RhinoDoc rhino;

        /// <summary>
        /// 本会话冻住的 Rhino 目标文档。GH 的预览几何画在 Rhino 视口里,所以「截 GH 预览」
        /// 实质是截那个视口 —— 而它必须是**会话目标**,不是当时恰好活动的那个文档。
        /// </summary>
        public RhinoDoc RhinoDocument =>
            rhino ?? throw new InvalidOperationException(
                "This session has no resolved Rhino document; the preview cannot be captured.");

        /// <summary>本 run 解析出的目标画布。<c>Instances.ActiveCanvas</c> 在 operation 路径上一律不可用。</summary>
        public GH_Document Document { get; }

        public Guid RunId { get; }

        public OperationCatalog<GhOperationContext> Catalog { get; }

        public CancellationToken Cancellation { get; }

        public void ThrowIfCancelled() => Cancellation.ThrowIfCancellationRequested();

        /// <summary>按实例 id 取组件;取不到就抛,由咽喉点统一转码。</summary>
        public IGH_DocumentObject Require(Guid instanceId)
        {
            IGH_DocumentObject item = Document.FindObject(instanceId, topLevelOnly: false);
            if (item == null)
            {
                throw new ArgumentException($"No component with instance id {instanceId} on the target canvas.");
            }
            return item;
        }

        public IGH_Component RequireComponent(Guid instanceId)
        {
            IGH_Component component = Require(instanceId) as IGH_Component;
            if (component == null)
            {
                throw new ArgumentException($"Object {instanceId} is not a component with input/output ports.");
            }
            return component;
        }
    }
}
