// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Common.Execution
{
    /// <summary>
    /// 执行入口的种类准入。三种 kind 全部启用后,这里只剩「未知整数」这一条 fail-closed ——
    /// 枚举经 StringEnumConverter(AllowIntegerValues=false) 传输,越界值在反序列化就被挡下,
    /// 但直接构造请求的进程内调用方仍可能塞进未定义值,故保留这道闸。
    /// 单一来源,Rhino 与 GH 两端共用同一条规则。
    /// </summary>
    public static class ExecutionKindPolicy
    {
        /// <summary>该种类当前是否可执行;不可执行时 <paramref name="errorCode"/> 给出稳定码,否则为空串。</summary>
        public static bool IsEnabled(ExecutionKind kind, out string errorCode)
        {
            if (kind == ExecutionKind.CSharpCode || kind == ExecutionKind.GhCode || kind == ExecutionKind.Operation)
            {
                errorCode = "";
                return true;
            }
            errorCode = SkillErrorCodes.InvalidRequest;
            return false;
        }
    }
}
