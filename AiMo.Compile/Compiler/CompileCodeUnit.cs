// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 脚本编译相关（CompileCodeUnit）
// 评价: 编译流程清晰
// 建议: 可增加缓存与错误汇总
namespace AiMo.Compile
{
    // 文件概述: 编译单元结构（内容 + 路径）。
    // 评价: 结构简单，易于传递。
    // 建议: 可考虑改为 record 以便调试输出。
    /// <summary>
    /// 编译单元（内容 + 虚拟文件路径）。
    /// </summary>
    public class CompileCodeUnit
    {
        /// <summary>
        /// 源代码内容。
        /// </summary>
        public string Content { get; }
        /// <summary>
        /// 逻辑文件路径（用于错误定位）。
        /// </summary>
        public string FilePath { get; }
        public CompileCodeUnit(string content, string filePath)
        {
            Content = content;
            FilePath = filePath;
        }
    }
}
