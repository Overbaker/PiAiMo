// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Execution
{
    /// <summary>目标独占租约；DeadlineUtc 只限制请求准入，持有期由 TerminationFence 的可观察终止决定。</summary>
    public sealed class TargetLease
    {
        public TargetKey Key { get; }
        public Guid RunId { get; }
        public DateTimeOffset DeadlineUtc { get; }
        public RunTerminationFence TerminationFence { get; }

        public TargetLease(TargetKey key, Guid runId, DateTimeOffset deadlineUtc, RunTerminationFence terminationFence)
        {
            Key = key;
            RunId = runId;
            DeadlineUtc = deadlineUtc;
            TerminationFence = terminationFence ?? throw new ArgumentNullException(nameof(terminationFence));
        }
    }
}
