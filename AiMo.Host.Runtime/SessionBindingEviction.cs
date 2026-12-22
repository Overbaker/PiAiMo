// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Common.Session
{
    /// <summary>
    /// 会话绑定的上限淘汰策略(纯函数)。超上限时保留最新的 <c>cap</c> 个(按 <see cref="SessionBinding.UpdatedAt"/> 降序),
    /// 淘汰最旧。<see cref="SessionBindingStore"/> 复用此策略。
    /// </summary>
    public static class SessionBindingEviction
    {
        /// <summary>进程内绑定的数量上限(类比 RhinoMCP 50)。</summary>
        public const int DefaultCap = 50;

        public static IReadOnlyList<SessionBinding> Evict(IEnumerable<SessionBinding> bindings, int cap)
        {
            if (bindings == null)
            {
                throw new ArgumentNullException(nameof(bindings));
            }
            if (cap < 0)
            {
                throw new ArgumentOutOfRangeException(nameof(cap));
            }

            List<SessionBinding> all = bindings.ToList();
            if (all.Count <= cap)
            {
                return all;
            }
            return all
                .OrderByDescending(binding => binding.UpdatedAt)
                .Take(cap)
                .ToList();
        }
    }
}
