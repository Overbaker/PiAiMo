// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Rhino;
using System;
using System.Threading;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// 一次 typed operation 的执行上下文。**只暴露已解析的目标文档与 run 身份** ——
    /// handler 拿不到会话、拿不到管道、拿不到报告构造器,所以它没有办法绕过咽喉点。
    /// </summary>
    public sealed class RhinoOperationContext
    {
        public RhinoOperationContext(
            RhinoDoc document, Guid runId,
            OperationCatalog<RhinoOperationContext> catalog, CancellationToken cancellation)
        {
            Document = document;
            RunId = runId;
            Catalog = catalog;
            Cancellation = cancellation;
        }

        /// <summary>
        /// 本 run 解析出的目标文档。<c>RhinoDoc.ActiveDoc</c> 在 operation 路径上一律不可用。
        /// Null for Host-scope operations (host-integration 9.6): they are registered in a Host group and never
        /// touch a document.
        /// </summary>
        public RhinoDoc Document { get; }

        public Guid RunId { get; }

        /// <summary>供 <c>describe_capabilities</c> 自描述用 —— 它是目录里的一条,自然要能读到目录。</summary>
        public OperationCatalog<RhinoOperationContext> Catalog { get; }

        /// <summary>
        /// 批量 handler 在**条目之间**自检用(design §6.4 第三个检查点)。
        /// 不自检的批量操作一旦开跑就只能等它做完 —— 一千条几何足够让「已取消」变成空话。
        /// </summary>
        public CancellationToken Cancellation { get; }

        /// <summary>
        /// 进 handler 前记下的原地变更计数,退出时与当前值比对。
        /// **放在 context 上而不是 adapter 上**:adapter 是宿主级单例,多个 run 并发时
        /// 存在它身上的标记会互相串味,而 context 每个 run 一份。
        /// </summary>
        internal long InPlaceMark { get; set; }

        /// <summary>
        /// The request's <c>expectedGeneration</c>. OperationHost checks it for mutating operations; a read-only
        /// document export (<c>export_snapshot</c>) checks it itself so the copy is the version the caller chose.
        /// </summary>
        internal long ExpectedGeneration { get; set; }

        /// <summary>
        /// The request's envelope <c>KeepInputs</c> with its documented default applied (true when omitted;
        /// host-integration 9.2). Operations that consume input objects read it here instead of from their
        /// parameters; the others ignore it.
        /// </summary>
        internal bool KeepInputs { get; set; } = true;

        public void ThrowIfCancelled() => Cancellation.ThrowIfCancellationRequested();

        /// <summary>不给覆盖值就用文档容差(design §15)。</summary>
        public double ToleranceOr(double absolute) =>
            absolute > 0 ? absolute : Document.ModelAbsoluteTolerance;

        public double AngleToleranceOr(double angle) =>
            angle > 0 ? angle : Document.ModelAngleToleranceRadians;
    }
}
