// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Router.Core
{
    /// <summary>
    /// 编排期的两个时限。做成可注入而非常量,是因为它们**决定了取消要多久才收敛** ——
    /// 硬编码 30 秒意味着任何一条取消路径的测试都得真等 30 秒,于是这些路径最终一条也不会被测。
    /// 默认值即 design 里定的那两个。
    /// </summary>
    public sealed record RouterTimeouts(TimeSpan DrainAfterCancel, TimeSpan SecondHopCancel)
    {
        /// <summary>取消已发往宿主之后,再等它自己给终态的上限。等不到就由 router 自己收尾。</summary>
        public static readonly TimeSpan DefaultDrainAfterCancel = TimeSpan.FromSeconds(30);

        /// <summary>第二跳取消用的独立时限 —— 它**不能**挂在已被取消的那个令牌上。</summary>
        public static readonly TimeSpan DefaultSecondHopCancel = TimeSpan.FromSeconds(30);

        public static readonly RouterTimeouts Default = new(DefaultDrainAfterCancel, DefaultSecondHopCancel);
    }
}
