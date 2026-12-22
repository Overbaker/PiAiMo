// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Execution;

namespace AiMo.Common.Abstractions
{
    /// <summary>
    /// Rhino/GH 侧的执行器。异步执行 <see cref="ExecutionRequest"/> 并返回不可变的 <see cref="ExecutionReport"/>。
    /// 取代旧 <c>bool RunScriptCommand(IExecutorInfo)</c> + LastExecutionReport/RunCommandError/Time 的可变状态模型。
    /// </summary>
    public interface IExecutor
    {
        Task<ExecutionReport> ExecuteAsync(ExecutionRequest request, CancellationToken cancellationToken);
    }
}
