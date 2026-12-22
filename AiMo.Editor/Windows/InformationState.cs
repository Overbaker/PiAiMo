// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: WPF 相关逻辑（InformationState）
// 评价: 结构简洁
// 建议: 可增加异常提示与状态控制
namespace AiMo.Editor.Windows
{
    /// <summary>
    /// 信息状态枚举
    /// 定义应用程序可能的信息显示状态
    /// </summary>
    enum InformationState
    {
        /// <summary>
        /// 无特殊信息
        /// </summary>
        None,

        /// <summary>
        /// 普通信息通知
        /// </summary>
        Information,

        /// <summary>
        /// 新版本可用
        /// </summary>
        NewVersion,
    }
}
