// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Threading;
using System.Threading.Tasks;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 一次 skill run 的只读句柄。生产者(宿主/runtime)持有底层 TCS + CTS 并负责置结果;
    /// 句柄仅对外暴露 <see cref="Completion"/> 与 <see cref="TryCancel"/>(已删除公开 SetResult/SetError)。
    /// </summary>
    public sealed class SkillRunHandle
    {
        readonly TaskCompletionSource<ExecutionReport> _completion;
        readonly CancellationTokenSource _cancellation;

        public SkillRunHandle(
            Guid runId,
            TaskCompletionSource<ExecutionReport> completion,
            CancellationTokenSource cancellation)
        {
            RunId = runId;
            _completion = completion ?? throw new ArgumentNullException(nameof(completion));
            _cancellation = cancellation ?? throw new ArgumentNullException(nameof(cancellation));
        }

        public Guid RunId { get; }

        public Task<ExecutionReport> Completion => _completion.Task;

        /// <summary>请求取消该 run;若取消源已释放则返回 false。</summary>
        public bool TryCancel()
        {
            try
            {
                _cancellation.Cancel();
                return true;
            }
            catch (ObjectDisposedException)
            {
                return false;
            }
        }
    }
}
