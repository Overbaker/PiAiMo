// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Common.Execution
{
    /// <summary>
    /// code lane 在 <see cref="ExecutionStatus.Validating"/> 内附带的编译子阶段。
    /// 非 code lane(阶段4 Operation)恒为 <see cref="None"/>。编译不是独立必经态。
    /// </summary>
    public enum CompilationPhase
    {
        /// <summary>非 code lane,或尚未进入编译。</summary>
        None = 0,
        Parsing = 1,
        Compiling = 2,
        Succeeded = 3,
        Failed = 4,
    }
}
