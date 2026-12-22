// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Common.Execution
{
    /// <summary>
    /// 自动 grounding 的采集级别(有序:级别越高包含越低)。混合模型扩展位。
    /// 本 change 仅实现 <see cref="Summary"/>;<see cref="Delta"/>/<see cref="Full"/> 为阶段4 预留。
    /// </summary>
    public enum GroundingMode
    {
        None = 0,
        Summary = 1,
        Delta = 2,
        Full = 3,
    }
}
