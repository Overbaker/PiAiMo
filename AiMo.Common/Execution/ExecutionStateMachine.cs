// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 执行状态机的单一权威:终态判定与合法迁移规则。宿主(块C)与契约测试(块A)共用,
    /// 保证状态只能沿非-Compiling 主序前进、终态不可逆,且任意活动态可直接失败/取消/超时。
    /// </summary>
    public static class ExecutionStateMachine
    {
        /// <summary>非终态主序。任何 code lane 的编译都发生在 <see cref="ExecutionStatus.Validating"/> 内,不占独立态。</summary>
        public static readonly IReadOnlyList<ExecutionStatus> ActiveOrder = Array.AsReadOnly(new[]
        {
            ExecutionStatus.Created,
            ExecutionStatus.Validating,
            ExecutionStatus.AcquiringTarget,
            ExecutionStatus.Queued,
            ExecutionStatus.Running,
            ExecutionStatus.Finalizing,
        });

        public static bool IsTerminal(ExecutionStatus status)
        {
            return status == ExecutionStatus.Succeeded
                || status == ExecutionStatus.Failed
                || status == ExecutionStatus.Cancelled
                || status == ExecutionStatus.TimedOut
                || status == ExecutionStatus.InputRequired;
        }

        /// <summary>
        /// 故障终态。<see cref="ExecutionStatus.InputRequired"/> **不在此列** ——
        /// 它是终态但不是失败,<c>ErrorCode</c> 恒空。公开是为了让报告工厂据此拒绝构造
        /// 「带错误码的非故障终态」这种自相矛盾的报告。
        /// </summary>
        public static bool IsFaultTerminal(ExecutionStatus status)
        {
            return status == ExecutionStatus.Failed
                || status == ExecutionStatus.Cancelled
                || status == ExecutionStatus.TimedOut;
        }

        /// <summary>
        /// 是否允许 <paramref name="from"/> → <paramref name="to"/> 的迁移。规则:
        /// 终态无出边;<see cref="ExecutionStatus.Succeeded"/> 只可由 <see cref="ExecutionStatus.Finalizing"/> 抵达;
        /// 失败/取消/超时可从任意活动态抵达;其余仅允许沿主序前进一步。
        /// </summary>
        public static bool CanTransition(ExecutionStatus from, ExecutionStatus to)
        {
            if (IsTerminal(from))
            {
                return false;
            }

            int fromIndex = IndexOf(from);
            if (fromIndex < 0)
            {
                // 未知/未定义的来源态不是合法活动态,不允许任何迁移。
                return false;
            }
            if (to == ExecutionStatus.Succeeded)
            {
                return from == ExecutionStatus.Finalizing;
            }
            if (to == ExecutionStatus.InputRequired)
            {
                // 只有真的跑起来的操作才谈得上「缺一个输入」。校验与取目标阶段缺参数是 InvalidRequest,
                // 不是提问 —— 那时还没有 preflight 跑过,没人知道该问什么。
                return from == ExecutionStatus.Running;
            }
            if (IsFaultTerminal(to))
            {
                return true;
            }
            return IndexOf(to) == fromIndex + 1;
        }

        static int IndexOf(ExecutionStatus status)
        {
            for (int i = 0; i < ActiveOrder.Count; i++)
            {
                if (ActiveOrder[i] == status)
                {
                    return i;
                }
            }
            return -1;
        }
    }
}
