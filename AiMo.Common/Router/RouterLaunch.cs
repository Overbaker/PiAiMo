// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Router
{
    /// <summary>监督者眼中 router 进程的状态。</summary>
    public enum RouterLaunchState
    {
        /// <summary>还没有结论。</summary>
        Starting,

        /// <summary>在监听，且是本监督者起的。关掉监督者就该收摊。</summary>
        ListeningOwned,

        /// <summary>
        /// 在监听，但**不是**本监督者起的。可以用，但关掉本监督者不会停止它 ——
        /// 这个区别必须让用户看见，否则他会以为自己已经收摊了。
        /// </summary>
        ListeningForeign,

        /// <summary>
        /// 进程活着，却始终没有可用的管道。**不可自愈** —— router 在监听池停手后不会自己退出，
        /// 而它还占着单实例互斥体，所以下一个也起不来。唯一出路是杀掉它再起。
        ///
        /// 判据里没有「读到了哪句错误信息」：它是纯粹由「活着 + 没有管道 + 已过截止」推出来的。
        /// </summary>
        Deaf,

        /// <summary>曾经可用，现在不在了。</summary>
        Stopped,

        /// <summary>起不来。原因见 <see cref="RouterLaunchVerdict.Failure"/>。</summary>
        Failed,
    }

    /// <summary>失败归因。是枚举而不是字符串：措辞会变，判据不该跟着变。</summary>
    public enum RouterLaunchFailure
    {
        None,

        /// <summary>exe 不在预期路径上。</summary>
        ExeMissing,

        /// <summary>router 只在 Windows 上可用，它以此退出码明确拒绝。</summary>
        NotWindows,

        /// <summary>进程以非零码退出。</summary>
        ExitedWithCode,

        /// <summary>进程起不来：权限、坏映像、策略拦截等。与「exe 根本不在」是两回事。</summary>
        StartFailed,
    }

    /// <summary>判定结果。</summary>
    public readonly struct RouterLaunchVerdict : IEquatable<RouterLaunchVerdict>
    {
        RouterLaunchVerdict(RouterLaunchState state, RouterLaunchFailure failure)
        {
            State = state;
            Failure = failure;
        }

        /// <summary>非失败结论。构造器是私有的，因此「成功却带着失败归因」无法被表达。</summary>
        public static RouterLaunchVerdict Of(RouterLaunchState state) =>
            state == RouterLaunchState.Failed
                ? throw new ArgumentException("Failed 必须给出归因，用 Failed(reason)。", nameof(state))
                : new RouterLaunchVerdict(state, RouterLaunchFailure.None);

        /// <summary>失败结论。归因不得为 None —— 那会退化成一个说不出原因的红灯。</summary>
        public static RouterLaunchVerdict Failed(RouterLaunchFailure failure) =>
            failure == RouterLaunchFailure.None
                ? throw new ArgumentException("失败必须有归因。", nameof(failure))
                : new RouterLaunchVerdict(RouterLaunchState.Failed, failure);

        public RouterLaunchState State { get; }

        /// <summary>仅在 <see cref="State"/> 为 <see cref="RouterLaunchState.Failed"/> 时非 None。</summary>
        public RouterLaunchFailure Failure { get; }

        public bool Equals(RouterLaunchVerdict other) => State == other.State && Failure == other.Failure;

        public override bool Equals(object? obj) => obj is RouterLaunchVerdict other && Equals(other);

        public override int GetHashCode() => ((int)State * 397) ^ (int)Failure;

        public override string ToString() =>
            Failure == RouterLaunchFailure.None ? State.ToString() : $"{State}({Failure})";
    }

    /// <summary>
    /// 判定所依据的全部观测量。
    ///
    /// **这里没有「router 打印了什么」这一项，是刻意的。**
    /// <c>RouterPipeServer.Start()</c> 只把监听槽位 <c>Task.Run</c> 出去便返回，
    /// 而 router 紧接着就打印管道名 —— 那一行证明的是「已排队」，不是「已就绪」。
    /// 以它为判据会让监督者过早报健康。就绪一律由 <see cref="PipeExists"/> 证明。
    ///
    /// 退役前的实现靠匹配 "remote link online" 之类的诊断文本判断连通性，
    /// 而那些文本出自后来被删除的远程承载 —— 文本判据在其来源消失后**静默失效**：
    /// 灯永远不亮，代码看上去毫无问题。所以这里一个字符串字段都没有。
    ///
    /// 曾经这里留过一项「stderr 命中监听放弃消息」，理由是「只当加速器不当裁判」。
    /// 那个理由**站不住**：它在判定顺序里排在管道存在性之前，于是一次文本匹配足以
    /// 把「正在服务」翻成「失聪」。已删除 —— 失聪现在纯由「活着 + 没有管道 + 已过截止」推出。
    /// </summary>
    public readonly struct RouterLaunchObservations
    {
        /// <summary>exe 不在预期路径上。此时不该起进程。</summary>
        public bool ExeMissing { get; init; }

        /// <summary>
        /// **起子进程之前**的那一次探测结果。**null 表示根本没探过**。
        ///
        /// 归属全靠它：管道在我们动手之前就存在，那么正在监听的必然不是我们的进程。
        /// 少了这一项，「已有一个在跑」与「我起的那个」在退出码上无法区分 ——
        /// 两条分支都返回 0，这是有意的（两者都不是错误）。
        ///
        /// **必须是三态而不是 bool**：用 bool 的话默认值 false 会把「从未探测」
        /// 伪装成「探测过且不存在」，于是薄壳一旦漏掉探测，判定就会宣称自有 ——
        /// 然后监督者会去 kill 一个别人的 router。这与 <see cref="ExitCode"/> 用可空类型是同一个理由。
        /// </summary>
        public bool? PipeExistedBeforeStart { get; init; }

        /// <summary>是否真的起了子进程。没起过就绝不可能自有。</summary>
        public bool ChildStarted { get; init; }

        /// <summary>当前这一次探测：命名管道是否存在。就绪的唯一证明。</summary>
        public bool PipeExists { get; init; }

        /// <summary>起进程本身失败了（权限、坏映像、路径在检查之后消失）。</summary>
        public bool StartFailed { get; init; }

        /// <summary>
        /// stdout 与 stderr 都已到达 EOF。
        ///
        /// 异步输出回调与终止事件之间**没有先后保证**，两条流之间也没有全局顺序。
        /// 所以「已退出且输出已收全」必须是两个条件同时成立，只看终止事件会截断尾部诊断。
        /// </summary>
        public bool StreamsAtEof { get; init; }

        /// <summary>
        /// 退出码。**未退出时为 null**，不是 0 —— 用 0 表示「还没退出」会把
        /// 「仍在运行」伪装成「成功退出」，这个错误在类型层面就不该可表达。
        ///
        /// 「是否已退出」不另设字段，就看它有没有值：两个字段会让
        /// 「已退出但没有退出码」这种自相矛盾的观测变得可表达，而它没有任何合理含义。
        /// </summary>
        public int? ExitCode { get; init; }

        /// <summary>是否已收到进程终止事件。等价于 <see cref="ExitCode"/> 有值。</summary>
        public bool Exited => ExitCode.HasValue;

        /// <summary>
        /// 启动截止时间已到。**由外部传入，判定自身不计时** ——
        /// 这样「截止之后迟到的健康证据不能翻盘」才是一条可证伪的性质。
        /// </summary>
        public bool TimedOut { get; init; }
    }

    /// <summary>
    /// 由观测量判定 router 状态。纯函数：不碰进程、不碰 UI、不取时钟、不碰文件系统。
    ///
    /// 它住在 contracts 而不是启动器里，因为启动器是 <c>net8.0-windows</c>，
    /// 其测试在 Linux 上跑不了 —— 判定写在窗口代码里等于一行都不可测，
    /// 而 <c>router-transport</c> 有一条要求叫「无宿主测试规模不得回退」。
    /// </summary>
    public static class RouterLaunchDecision
    {
        /// <summary>router 以此退出码表示「本平台不可用」。</summary>
        public const int ExitUnusable = 2;

        /// <summary>
        /// 判定。分支顺序即优先级，**全函数**：任意观测组合都返回一个结论，从不抛异常。
        ///
        /// 贯穿始终的一条原则：<see cref="RouterLaunchObservations.PipeExists"/> 为 false 时
        /// 绝不判为在监听。把失聪误报成健康，用户面对的是「绿灯 + 进程在跑 + 调用全超时」；
        /// 把健康误报成失聪，用户只是多点一次重启。两类误判的代价不对称，判据向安全的一侧倒。
        /// </summary>
        public static RouterLaunchVerdict Decide(in RouterLaunchObservations observations)
        {
            // 管道在我们动手之前就存在 —— 无论后续发生什么，我们都不是它的主人。
            if (observations.PipeExistedBeforeStart == true)
            {
                return observations.PipeExists
                    ? RouterLaunchVerdict.Of(RouterLaunchState.ListeningForeign)
                    : RouterLaunchVerdict.Of(RouterLaunchState.Stopped);
            }

            // 没起过子进程而管道在，那管道必然是别人的。**这条排在 exe 缺失之前**：
            // exe 找不到但已经有 router 在服务时，用户要的是「能用」，不是一个红灯。
            if (!observations.ChildStarted && observations.PipeExists)
            {
                return RouterLaunchVerdict.Of(RouterLaunchState.ListeningForeign);
            }

            if (observations.ExeMissing) return RouterLaunchVerdict.Failed(RouterLaunchFailure.ExeMissing);
            if (observations.StartFailed) return RouterLaunchVerdict.Failed(RouterLaunchFailure.StartFailed);

            // 没做过启动前探测就无从谈归属。此时管道存在只能算别人的 ——
            // 宁可少认一个自己的，也不能认领一个别人的然后去 kill 它。
            if (observations.PipeExistedBeforeStart == null)
            {
                return observations.PipeExists
                    ? RouterLaunchVerdict.Of(RouterLaunchState.ListeningForeign)
                    : RouterLaunchVerdict.Of(RouterLaunchState.Starting);
            }

            if (!observations.Exited)
            {
                if (observations.PipeExists && observations.ChildStarted)
                {
                    return RouterLaunchVerdict.Of(RouterLaunchState.ListeningOwned);
                }
                // 活着、没有管道、且已过截止 —— 这就是失聪的可观测签名。
                // 「一直没起来」与「起来过又聋了」在这里合并成一个状态，因为对用户是同一个动作：
                // 杀掉再起（它占着互斥体，不杀掉下一个也起不来）。
                if (observations.TimedOut) return RouterLaunchVerdict.Of(RouterLaunchState.Deaf);
                return RouterLaunchVerdict.Of(RouterLaunchState.Starting);
            }

            // 已退出但输出还没收全：结论未定。急着下判断会丢掉最后一行诊断，
            // 而那一行往往正是失败原因。
            if (!observations.StreamsAtEof) return RouterLaunchVerdict.Of(RouterLaunchState.Starting);

            // 子进程没了但管道还在 —— 并发启动竞争落败，别人赢了。服务可用，只是不归我们。
            if (observations.PipeExists) return RouterLaunchVerdict.Of(RouterLaunchState.ListeningForeign);

            if (observations.ExitCode == ExitUnusable)
            {
                return RouterLaunchVerdict.Failed(RouterLaunchFailure.NotWindows);
            }
            if (observations.ExitCode is int code && code != 0)
            {
                return RouterLaunchVerdict.Failed(RouterLaunchFailure.ExitedWithCode);
            }
            return RouterLaunchVerdict.Of(RouterLaunchState.Stopped);
        }
    }
}
