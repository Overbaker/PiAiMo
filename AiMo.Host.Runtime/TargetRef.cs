// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Targeting;

namespace AiMo.Common.Session
{
    /// <summary>
    /// 持久化用的轻量目标引用:足以重解析并重验证 live target,不含 transcript。
    /// </summary>
    public sealed class TargetRef
    {
        /// <summary>运行期文档身份(每进程随机铸造);仅在同一进程内有意义,不可作为持久键。</summary>
        public Guid RhinoDocumentId { get; set; }

        public Guid DocumentId { get; set; }
        public Guid InstanceId { get; set; }
        public string DisplayTag { get; set; } = "";

        /// <summary>Rhino 文档的磁盘路径 —— 跨进程重解析与重验证的依据。未保存的文档没有路径,故不可绑定。</summary>
        public string DocumentPath { get; set; } = "";

        public string DocumentName { get; set; } = "";

        public static TargetRef From(SkillRunTargetInfo info)
        {
            if (info == null)
            {
                throw new ArgumentNullException(nameof(info));
            }
            return new TargetRef
            {
                RhinoDocumentId = info.RhinoDocumentId,
                DocumentId = info.DocumentId,
                InstanceId = info.InstanceId,
                DisplayTag = info.DisplayTag,
                DocumentPath = info.DocumentPath,
                DocumentName = info.DocumentName,
            };
        }
    }
}
