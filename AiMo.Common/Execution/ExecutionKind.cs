// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Common.Execution
{
    /// <summary>
    /// 一次执行的种类。三者共用同一 target / lease / deadline / undo / grounding / result 契约;
    /// <see cref="Operation"/> 经插件侧 OperationCatalog 分派,不为每个操作新增管道动词。
    /// </summary>
    public enum ExecutionKind
    {
        /// <summary>细粒度 typed 操作,由插件侧 OperationCatalog 按 (name, version) 精确分派。</summary>
        Operation = 0,

        /// <summary>Rhino 侧整段 C# 代码逃生舱。</summary>
        CSharpCode = 1,

        /// <summary>Grasshopper 侧整段脚本逃生舱。</summary>
        GhCode = 2,
    }
}
