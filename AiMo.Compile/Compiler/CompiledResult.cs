// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 脚本编译相关（CompiledResult）
// 评价: 编译流程清晰
// 建议: 可补充枚举说明与使用场景

namespace AiMo.Compile
{
    public readonly struct CompiledResult
    {
        public string PdbPath { get; }
        public string DllPath { get; }
        public bool IsUnset => string.IsNullOrEmpty(DllPath);
        public CompiledResult(string dllPath, string pdbPath)
        {
            PdbPath = pdbPath;
            DllPath = dllPath;
        }
        public static CompiledResult Unset => new CompiledResult("", "");


    }
}
