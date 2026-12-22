// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 运行模式定义（ExecuterMode）
// 评价: 类型清晰
// 建议: 可补充枚举说明与使用场景
namespace AiMo.Compile.Mode
{
    public enum ExecuterMode
    {
        /// <summary>
        /// 此时AiMo独立运行
        /// </summary>
        None = 100,
        /// <summary>
        /// 此时AiMo连接到 Rhino
        /// </summary>
        Rhino = 200,
        /// <summary>
        /// 此时AiMo连接到 Grasshopper
        /// </summary>
        Grasshopper = 300,
    }
}
