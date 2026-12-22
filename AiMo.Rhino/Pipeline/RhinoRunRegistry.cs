// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Threading;
using AiMo.Common.Abstractions;
using AiMo.Common.Execution;

namespace AiMo.Rhino.Pipeline
{
    /// <summary>
    /// 单次 skill run 的会话上下文:命令回调据此运行「当前 run」并回填结果/异常。
    /// 因 Rhino 并行度恒 =1(<see cref="RhinoExecutionQueue"/> 串行),任意时刻至多一个 current。
    /// 携带 per-session 的 <see cref="IDebugPrinter"/>(旧经 IExecutorInfo 传递,现随 run 传递),
    /// 使脚本 print 仍流式回到本会话管道。
    /// </summary>
    public sealed class RhinoRunSession
    {
        public RhinoRunSession(Guid runId, IDebugPrinter printer, bool undoPerRun)
        {
            RunId = runId;
            Printer = printer;
            UndoPerRun = undoPerRun;
            State = new RunStateTracker(runId);
        }

        public Guid RunId { get; }

        /// <summary>本 run 的生命周期状态。单向前进、终态不可逆,由 <see cref="RunStateTracker"/> 保证。</summary>
        public RunStateTracker State { get; }
        public IDebugPrinter Printer { get; }
        public bool UndoPerRun { get; }
        public string ResultType { get; set; } = "null";
        public string ResultText { get; set; } = "";
        public string Error { get; set; } = "";

        /// <summary>
        /// 命令回调的武装闩(task 8.1b)。取代旧的 <c>Executed</c> 标志 —— 那个只问「本 run 执行过没有」,
        /// 于是一个在飞的 LinkSelect 交互重跑能凭此抢走本 run 的回调,用错误的文档执行并回填结果。
        /// </summary>
        public RunCommandArming Arming { get; } = new RunCommandArming();

        /// <summary>由 RunCurrent 回填的 per-run undo 检查点信息(UndoPerRun 时非空)。</summary>
        public UndoInfo Undo { get; set; }

        /// <summary>
        /// 由 RunCurrent 在执行窗口关闭后回填的观测副作用(aimo-continuation-integrity D4)。
        /// null = 脚本体未在观测窗口内运行,或观测不可用 —— 调用方 SHALL 当作「未知」,不是「无副作用」。
        /// </summary>
        public EffectSet Effects { get; set; }

        ExecutionReport _report;

        /// <summary>本 run 已胜出的终态报告(仅 <see cref="TrySetReport"/> 成功后非空)。</summary>
        public ExecutionReport Report => Volatile.Read(ref _report);

        /// <summary>
        /// 恰一次保留终态报告。报告 runId 必须匹配本 session;已有胜出者则返回 false(不覆盖),
        /// 与 <see cref="State"/> 的终态抢占共同保证一个 run 只有一个终态。
        /// </summary>
        public bool TrySetReport(ExecutionReport report)
        {
            if (report == null)
            {
                throw new ArgumentNullException(nameof(report));
            }
            if (report.RunId != RunId)
            {
                throw new ArgumentException("Report runId does not match the run session.", nameof(report));
            }
            if (!ExecutionStateMachine.IsTerminal(report.Status))
            {
                throw new ArgumentException("Run session only retains a terminal report.", nameof(report));
            }
            return Interlocked.CompareExchange(ref _report, report, null) == null;
        }
    }

    /// <summary>
    /// 当前在飞 run 登记表(task 3.2「CSharpScriptCommand 只执行 runId 匹配的 run」)。
    /// skill run 入队时 <see cref="Begin"/>,命令回调读 <see cref="Current"/> 回填,run 结束 <see cref="End"/>。
    /// 无 current 时命令回调走交互式(LinkSelect)重跑当前已加载脚本,不产报告。
    /// </summary>
    public sealed class RhinoRunRegistry
    {
        readonly object _gate = new object();
        RhinoRunSession _current;

        public void Begin(RhinoRunSession session)
        {
            if (session == null)
            {
                throw new ArgumentNullException(nameof(session));
            }
            lock (_gate)
            {
                _current = session;
            }
        }

        public RhinoRunSession Current
        {
            get { lock (_gate) { return _current; } }
        }

        /// <summary>释放 current;仅当 runId 匹配当前 session 时清除(防迟到清除)。</summary>
        public void End(Guid runId)
        {
            lock (_gate)
            {
                if (_current != null && _current.RunId == runId)
                {
                    _current = null;
                }
            }
        }
    }
}
