// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 单次 run 的**有状态**生命周期跟踪器,是宿主(Rhino/GH)推进状态的唯一权威。
    /// 迁移合法性一律委托 <see cref="ExecutionStateMachine.CanTransition"/>(单一规则来源),本类只负责
    /// 线程安全地持有当前状态并保证:状态只能沿主序前进、终态不可逆、终态**恰由一个**调用者抢到。
    /// <see cref="ExecutionStatus.Created"/> 为初始态;编译发生在 <see cref="ExecutionStatus.Validating"/> 内,
    /// 不设 Compiling 必经态。
    /// </summary>
    public sealed class RunStateTracker
    {
        readonly object _gate = new object();
        ExecutionStatus _status = ExecutionStatus.Created;

        public RunStateTracker(Guid runId)
        {
            RunId = runId;
        }

        public Guid RunId { get; }

        public ExecutionStatus Status
        {
            get { lock (_gate) { return _status; } }
        }

        public bool IsTerminal
        {
            get { lock (_gate) { return ExecutionStateMachine.IsTerminal(_status); } }
        }

        /// <summary>
        /// 尝试迁移到 <paramref name="next"/>。非法迁移(倒退、跳级、自终态再转换)返回 false 且**不改变**当前状态。
        /// 并发调用同一终态时只有第一个返回 true —— 据此保证一个 run 恰好产出一个终态。
        /// </summary>
        public bool TryAdvance(ExecutionStatus next)
        {
            lock (_gate)
            {
                return TryTransitionLocked(next);
            }
        }

        /// <summary>
        /// 抢占终态并按需补齐主序 —— "哪些终态要先补主序"这条规则只此一份,不散在各宿主里各写一遍。
        /// 补齐与抢占在**同一次持锁内**完成:分成两次调用会留下"补齐了却被并发终态截走"的窗口。
        /// 补与不补由 <see cref="ExecutionStateMachine.CanTransition"/> 推出而非按终态名写死,于是
        /// <see cref="ExecutionStatus.InputRequired"/>(只可由 <see cref="ExecutionStatus.Running"/> 抵达)
        /// 绝不会被补到 <see cref="ExecutionStatus.Finalizing"/> ——补了它就再也抵达不了,run 会停在
        /// Finalizing 上等不到任何终态;故障终态(从任意活动态皆可抵达)也不会被凭空补出一段没发生过的轨迹。
        /// </summary>
        public bool TryCommitTerminal(ExecutionStatus terminal)
        {
            if (!ExecutionStateMachine.IsTerminal(terminal))
            {
                throw new ArgumentException("Non-terminal status must be reached via TryAdvanceThrough.", nameof(terminal));
            }

            lock (_gate)
            {
                // 仅当"从当前到不了、但站上 Finalizing 就到得了"时才补 —— 目前只有 Succeeded 命中这一条。
                if (!ExecutionStateMachine.CanTransition(_status, terminal)
                    && ExecutionStateMachine.CanTransition(ExecutionStatus.Finalizing, terminal))
                {
                    TryAdvanceThroughLocked(ExecutionStatus.Finalizing);
                }
                return TryTransitionLocked(terminal);
            }
        }

        /// <summary>
        /// 沿主序**逐步**推进到 <paramref name="target"/>,补齐中间态(如 Validating→Running 会真实经过 AcquiringTarget、Queued)。
        /// 每一步都过 <see cref="ExecutionStateMachine.CanTransition"/>,不绕开唯一合法性权威;宿主因此只需在真正
        /// 有意义的点调用,无需为满足主序而散落无谓的 TryAdvance。已处于或已越过 <paramref name="target"/> 时返回 false。
        /// 终态请用 <see cref="TryCommitTerminal"/>。
        /// </summary>
        public bool TryAdvanceThrough(ExecutionStatus target)
        {
            if (ExecutionStateMachine.IsTerminal(target))
            {
                throw new ArgumentException("Terminal status must be reached via TryCommitTerminal.", nameof(target));
            }

            lock (_gate)
            {
                return TryAdvanceThroughLocked(target);
            }
        }

        bool TryTransitionLocked(ExecutionStatus next)
        {
            if (!ExecutionStateMachine.CanTransition(_status, next))
            {
                return false;
            }
            _status = next;
            return true;
        }

        bool TryAdvanceThroughLocked(ExecutionStatus target)
        {
            int from = IndexOf(_status);
            int to = IndexOf(target);
            // 目标不在当前之后(已处于/已越过/已终态)→ 原地不动。先判定再推进,避免「返回 false 却已改状态」。
            if (from < 0 || to <= from)
            {
                return false;
            }

            while (_status != target)
            {
                ExecutionStatus next = ExecutionStateMachine.ActiveOrder[IndexOf(_status) + 1];
                if (!ExecutionStateMachine.CanTransition(_status, next))
                {
                    return false;
                }
                _status = next;
            }
            return true;
        }

        static int IndexOf(ExecutionStatus status)
        {
            for (int i = 0; i < ExecutionStateMachine.ActiveOrder.Count; i++)
            {
                if (ExecutionStateMachine.ActiveOrder[i] == status)
                {
                    return i;
                }
            }
            return -1;
        }
    }
}
