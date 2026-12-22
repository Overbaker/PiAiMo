// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Targeting
{
    /// <summary>
    /// 请求侧的目标选择条件(统一 Guid)。空 <see cref="Guid.Empty"/> 表示未指定该维度。
    /// Rhino 用 <see cref="RhinoDocumentId"/> 显式定位文档以消除 ActiveDoc 漂移;
    /// Grasshopper 用 <see cref="InstanceId"/> + <see cref="DocumentId"/> 定位目标组件。
    /// </summary>
    public sealed class SkillRunTargetSelector
    {
        public TargetKind Kind { get; set; } = TargetKind.Rhino;

        /// <summary>Rhino 目标文档标识(显式,禁止执行侧回落 ActiveDoc)。</summary>
        public Guid RhinoDocumentId { get; set; }

        /// <summary>GH 目标组件实例 Id。</summary>
        public Guid InstanceId { get; set; }

        /// <summary>GH 目标组件所在文档 Id。</summary>
        public Guid DocumentId { get; set; }

        public string DocumentName { get; set; } = "";

        public string ComponentName { get; set; } = "";
    }
}
