// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Targeting
{
    /// <summary>
    /// lease 实际解析出的目标信息(由执行侧产生,不由客户端回填)。
    /// <see cref="InstanceId"/> 取代旧 ComponentId 并统一为 Guid;新增 <see cref="RhinoDocumentId"/> 与
    /// <see cref="TargetGeneration"/> 以支持文档标识与取消隔离。
    /// </summary>
    public sealed class SkillRunTargetInfo
    {
        public Guid RhinoDocumentId { get; set; }
        public Guid DocumentId { get; set; }
        public Guid InstanceId { get; set; }
        public long TargetGeneration { get; set; }
        public string DocumentName { get; set; } = "";
        public string DocumentPath { get; set; } = "";
        public string ComponentName { get; set; } = "";
        public string DisplayTag { get; set; } = "";

        /// <summary>
        /// 身份取自会话、世代取自执行侧,合成一份回报。
        ///
        /// 两者的来源天然不同:身份在建会话时定下且整个会话不变,世代只有执行侧知道(它才看得到
        /// 这一轮改没改成东西)。管道层若直接把会话身份整个赋回报告,就会把执行侧刚写进去的世代抹掉 ——
        /// 调用方于是永远读到 0,也就永远没法给出有意义的 expectedGeneration,乐观并发形同虚设。
        /// </summary>
        public SkillRunTargetInfo WithGeneration(long generation) => new SkillRunTargetInfo
        {
            RhinoDocumentId = RhinoDocumentId,
            DocumentId = DocumentId,
            InstanceId = InstanceId,
            TargetGeneration = generation,
            DocumentName = DocumentName,
            DocumentPath = DocumentPath,
            ComponentName = ComponentName,
            DisplayTag = DisplayTag,
        };
    }
}
