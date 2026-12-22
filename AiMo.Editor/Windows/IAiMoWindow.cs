// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: WPF 窗口逻辑（IAiMoWindow）
// 评价: 界面职责明确
// 建议: 可增加异常提示与状态控制
using AiMo.Common.Abstractions;

namespace AiMo.Editor.Windows
{
    /// <summary>
    /// AiMo窗口接口定义
    /// 所有AiMo窗口都应实现此接口
    /// </summary>
    interface IAiMoWindow : IDebugPrinter
    {
        /// <summary>
        /// 更新窗口状态
        /// </summary>
        void UpdateState();

        /// <summary>
        /// 窗口是否处于关闭激活状态
        /// </summary>
        bool CloseActived { get; }
    }
}
