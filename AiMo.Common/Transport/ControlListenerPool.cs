// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Threading;

namespace AiMo.Common.Transport
{
    /// <summary>一个监听槽位收尾时该做什么。</summary>
    public enum ListenerReplacement
    {
        /// <summary>不补:池子已 dispose,或本槽位在 accept 成功时已经补过了。</summary>
        None = 0,

        /// <summary>立刻补一个 —— accept 成功后的正常续接。</summary>
        Immediate = 1,

        /// <summary>退避后再补 —— accept 之前就失败了,可能是瞬时竞态。</summary>
        AfterBackoff = 2,

        /// <summary>连续失败到顶,停手并**说出来**。静默停手会表现成「AiMo 无声无息地不响应了」。</summary>
        GiveUp = 3,
    }

    /// <summary>
    /// 控制管道监听池的补队策略。**纯逻辑,无管道、无宿主** —— 因而能在本机被真正测到。
    ///
    /// 存在的理由是一个真实缺陷(2026-07-26 并发实测复现):原先只在 accept **成功后**补队,
    /// 于是 <c>Create</c> / <c>WaitForConnection</c> 抛出时槽位直接消失,监听池只缩不长,
    /// 4 次失败后控制管道**永久失聪** —— 而且没有任何报错,客户端只看到连不上。
    ///
    /// 但无条件补队又会把环境性永久失败(运行时不兼容、管道名被占)变成崩溃循环 ——
    /// 那正是当初不补队的理由。两者用「退避 + 连续失败上限」同时满足:
    /// 瞬时失败立刻恢复,永久失败在 <see cref="MaxConsecutiveStartupFailures"/> 次后停手并报出来。
    /// **accept 成功即清零** —— 计的是「连续」失败,不是累计。
    ///
    /// 两个插件共用这一份:各写一遍必然长歪,而长歪的那一侧会安静地失聪。
    /// </summary>
    public sealed class ControlListenerPool
    {
        public const int DefaultSlotCount = 4;
        public const int DefaultMaxConsecutiveStartupFailures = 8;
        public const int DefaultRetryDelayMilliseconds = 200;

        int consecutiveStartupFailures;
        volatile bool disposed;

        public ControlListenerPool(
            int slotCount = DefaultSlotCount,
            int maxConsecutiveStartupFailures = DefaultMaxConsecutiveStartupFailures,
            int retryDelayMilliseconds = DefaultRetryDelayMilliseconds)
        {
            if (slotCount < 1) throw new ArgumentOutOfRangeException(nameof(slotCount));
            if (maxConsecutiveStartupFailures < 1) throw new ArgumentOutOfRangeException(nameof(maxConsecutiveStartupFailures));
            if (retryDelayMilliseconds < 0) throw new ArgumentOutOfRangeException(nameof(retryDelayMilliseconds));

            SlotCount = slotCount;
            MaxConsecutiveStartupFailures = maxConsecutiveStartupFailures;
            RetryDelayMilliseconds = retryDelayMilliseconds;
        }

        public int SlotCount { get; }
        public int MaxConsecutiveStartupFailures { get; }
        public int RetryDelayMilliseconds { get; }

        public bool IsDisposed => disposed;

        /// <summary>当前连续的 accept 前失败次数。到顶即停止补队。</summary>
        public int ConsecutiveStartupFailures => Volatile.Read(ref consecutiveStartupFailures);

        public void MarkDisposed() => disposed = true;

        /// <summary>
        /// 某槽位 accept 成功。清零连续失败计数并要求**立刻**补一个 —— 处理请求期间池子仍须是满的,
        /// 否则一个慢请求就会让并发连接排不进来。
        /// </summary>
        public ListenerReplacement OnAccepted()
        {
            if (disposed) return ListenerReplacement.None;
            Interlocked.Exchange(ref consecutiveStartupFailures, 0);
            return ListenerReplacement.Immediate;
        }

        /// <summary>
        /// 某槽位收尾。<paramref name="alreadyReplaced"/> 为真表示它在 accept 成功时已经补过了 ——
        /// **每个槽位恰好补一个替补**,补两个会让池子无限膨胀。
        /// </summary>
        public ListenerReplacement OnSlotFinished(bool alreadyReplaced)
        {
            if (alreadyReplaced || disposed) return ListenerReplacement.None;

            return Interlocked.Increment(ref consecutiveStartupFailures) <= MaxConsecutiveStartupFailures
                ? ListenerReplacement.AfterBackoff
                : ListenerReplacement.GiveUp;
        }
    }
}
