// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Common.Router
{
    /// <summary>
    /// 把监督过程中到达的事件归约成 <see cref="RouterLaunchObservations"/>。
    ///
    /// 存在的理由是**顺序无关**：异步输出回调与进程终止事件之间没有先后保证，
    /// stdout 与 stderr 之间也没有全局顺序。在回调里现场采样进程状态，
    /// 判定就会依赖一个不受控的交错 —— 同一次启动，两次跑出两种结论。
    /// 把事件先归约成事实、再一次性判定，交错就影响不到结论。
    ///
    /// 无 IO：事件由外部薄壳喂进来。这让整套逻辑在没有 Windows、没有 Rhino 的机器上可测。
    /// </summary>
    public sealed class RouterLaunchReducer
    {
        readonly object gate = new object();
        bool exeMissing;
        bool? pipeExistedBeforeStart;
        bool childStarted;
        bool pipeExists;
        bool startFailed;
        bool stdoutAtEof;
        bool stderrAtEof;
        bool timedOut;
        int? exitCode;

        /// <summary>
        /// 起子进程之前的那一次探测。归属判定的全部依据。
        ///
        /// **单次赋值**：第二次调用会被忽略。否则一次误调用 <c>ObservePipeBeforeStart(false)</c>
        /// 就能把「启动前已有别人的 router」这个事实擦掉，随后判定会宣称自有。
        /// </summary>
        public void ObservePipeBeforeStart(bool exists)
        {
            lock (gate)
            {
                if (pipeExistedBeforeStart.HasValue) return;
                pipeExistedBeforeStart = exists;
                pipeExists = exists;
            }
        }

        /// <summary>确实起了子进程。没起过就绝不可能自有。</summary>
        public void ObserveChildStarted()
        {
            lock (gate) childStarted = true;
        }

        /// <summary>exe 不在预期路径上，因此没有起进程。</summary>
        public void ObserveExeMissing()
        {
            lock (gate) exeMissing = true;
        }

        /// <summary>
        /// 一次管道探测。**不锁存** —— 管道会消失（监听池停手、进程被杀），最新一次才算数。
        /// 把「见过一次」当成「一直在」，失聪就会被永久报成健康。
        /// </summary>
        public void ObservePipe(bool exists)
        {
            lock (gate) pipeExists = exists;
        }

        /// <summary>起进程本身失败了。与「exe 不在」分开：前者可能是权限或坏映像。</summary>
        public void ObserveStartFailed()
        {
            lock (gate) startFailed = true;
        }

        /// <summary>
        /// 进程终止事件。**单次赋值** —— 重复投递不得把一个非零退出码改写成 0，
        /// 那会把崩溃说成正常收尾。
        /// </summary>
        public void ObserveExited(int code)
        {
            lock (gate)
            {
                if (exitCode.HasValue) return;
                exitCode = code;
            }
        }

        public void ObserveStdoutEof()
        {
            lock (gate) stdoutAtEof = true;
        }

        public void ObserveStderrEof()
        {
            lock (gate) stderrAtEof = true;
        }

        /// <summary>启动截止时间已到。时间由外部判断，本类不取时钟。</summary>
        public void ObserveTimedOut()
        {
            lock (gate) timedOut = true;
        }

        /// <summary>
        /// 取一份一致的观测快照。**整体加锁** —— 逐字段读会让判定看到
        /// 「已退出但没有退出码」这类根本不存在过的中间态。
        /// </summary>
        public RouterLaunchObservations Snapshot()
        {
            lock (gate)
            {
                return new RouterLaunchObservations
                {
                    ExeMissing = exeMissing,
                    PipeExistedBeforeStart = pipeExistedBeforeStart,
                    ChildStarted = childStarted,
                    PipeExists = pipeExists,
                    StartFailed = startFailed,
                    StreamsAtEof = stdoutAtEof && stderrAtEof,
                    ExitCode = exitCode,
                    TimedOut = timedOut,
                };
            }
        }

        public RouterLaunchVerdict Decide()
        {
            RouterLaunchObservations observations = Snapshot();
            return RouterLaunchDecision.Decide(in observations);
        }
    }
}
