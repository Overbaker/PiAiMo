// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Common.Execution
{
    /// <summary>
    /// 一次执行的生命周期状态。**非-Compiling 必经态**:code lane 的编译体现为
    /// <see cref="Validating"/> 内的 <see cref="CompilationPhase"/>,而非独立必经态。
    /// 状态只能沿 Created → Validating → AcquiringTarget → Queued → Running → Finalizing → 终态 前进。
    /// </summary>
    public enum ExecutionStatus
    {
        Created = 0,
        Validating = 1,
        AcquiringTarget = 2,
        Queued = 3,
        Running = 4,
        Finalizing = 5,

        // 终态(不可逆)
        Succeeded = 6,
        Failed = 7,
        Cancelled = 8,
        TimedOut = 9,

        /// <summary>
        /// 操作需要用户补一个缺失的输入才能继续。**终态,不是暂停态** ——
        /// 传输是一请求帧一响应帧后即关闭,服务器发不出后续请求;而暂停态还要同时破坏
        /// 「终态不可逆」与「活动态只沿主序前进一步」两条不变量。
        ///
        /// 客户端带答案发**新 RunId** 重试(摘要变了,旧 ID 必被幂等拒绝)。抵达此态即释放
        /// run 槽位与文档租约 —— 否则一个走神的调用方会把文档锁到超时为止。
        ///
        /// 它**不是故障**:<c>ErrorCode</c> 恒空,故不可由 <see cref="ExecutionReport.Fault"/> 构造。
        /// </summary>
        InputRequired = 10,
    }
}
