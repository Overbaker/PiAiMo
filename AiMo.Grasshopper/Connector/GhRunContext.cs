// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Execution;

namespace AiMo.Grasshopper.Connector
{
    /// <summary>
    /// 带 runId / generation / CTS 的 GH run 上下文,取代 PendingSkillRun + ManualResetEventSlim 轮询。
    /// GH 求解不可抢占,故用 generation fence:取消递增 generation,取消后的迟到 solution 回调经 <see cref="TryComplete"/>
    /// 变 no-op,不污染新 run。CTS 私有(仅暴露 <see cref="Token"/>),取消只能经 <see cref="Cancel"/> 走以确保 fence 生效。
    /// </summary>
    public sealed class GhRunContext
    {
        readonly object _gate = new object();
        readonly CancellationTokenSource _cancellation = new CancellationTokenSource();
        readonly TaskCompletionSource<ExecutionReport> _completion =
            new TaskCompletionSource<ExecutionReport>(TaskCreationOptions.RunContinuationsAsynchronously);
        long _generation;
        bool _completed;
        bool _cancelled;
        ExecutionReport _report;

        public GhRunContext(Guid runId, long generation)
        {
            RunId = runId;
            _generation = generation;
            State = new RunStateTracker(runId);
        }

        public Guid RunId { get; }

        /// <summary>本 run 的生命周期状态。终态由状态机抢占,保证单向前进且终态不可逆。</summary>
        public RunStateTracker State { get; }

        public CancellationToken Token => _cancellation.Token;

        public bool IsCancellationRequested => _cancellation.IsCancellationRequested;

        public long Generation
        {
            get { lock (_gate) { return _generation; } }
        }

        /// <summary>已接纳并保留的终态结果(仅 <see cref="TryComplete"/> 成功后非空)。</summary>
        public ExecutionReport Report
        {
            get { lock (_gate) { return _report; } }
        }

        /// <summary>
        /// 在 <see cref="TryComplete"/> 接纳终态报告时完成。等待者据此阻塞,取代 ManualResetEventSlim 轮询;
        /// 取消路径不在此完成——取消的终态报告由等待方按 <see cref="Token"/> 自行产出。
        /// </summary>
        public Task<ExecutionReport> Completion => _completion.Task;

        /// <summary>取消该 run 并递增 generation(使旧回调失效),返回新 generation。CTS 取消在锁外执行以避免回调死锁。</summary>
        public long Cancel()
        {
            long newGeneration;
            lock (_gate)
            {
                _cancelled = true;
                newGeneration = ++_generation;
            }
            try
            {
                _cancellation.Cancel();
            }
            catch (ObjectDisposedException)
            {
            }
            catch (AggregateException)
            {
                // 取消回调抛出的异常不应传播出 Cancel。
            }
            return newGeneration;
        }

        /// <summary>
        /// 原子准入并保留结果:仅当 runId 与 report.RunId 均等于本上下文 <see cref="RunId"/>、generation 匹配当前且未完成时接受(返回 true 并保留 <paramref name="report"/>)。
        /// 取消后/迟到/异 run 的回调返回 false(no-op)。准入与保留在同一锁内完成,杜绝准入到发布之间的竞态。
        /// </summary>
        public bool TryComplete(Guid runId, long generation, ExecutionReport report)
        {
            if (report == null)
            {
                throw new ArgumentNullException(nameof(report));
            }
            lock (_gate)
            {
                if (_completed
                    || _cancelled
                    || runId != RunId
                    || report.RunId != RunId
                    || generation != _generation
                    || !ExecutionStateMachine.IsTerminal(report.Status))
                {
                    // 取消后一律拒绝(取消的 run 由管线单独产出 Cancelled/TimedOut);非终态/迟到/异 run 亦 no-op。
                    return false;
                }
                // 补齐主序与终态抢占必须不可分割;InputRequired 则由 Running 直接抵达。
                if (!State.TryCommitTerminal(report.Status))
                {
                    return false;
                }
                _report = report;
                _completed = true;
            }
            // 发布在锁外:continuation 不得在持锁时同步跑,避免回调重入本上下文造成死锁。
            _completion.TrySetResult(report);
            return true;
        }
    }
}
