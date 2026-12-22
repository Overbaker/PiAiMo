// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Threading;

namespace AiMo.Common.Execution
{
    public enum ExecutionCancellationReason
    {
        None = 0,
        Deadline = 1,
        External = 2,
    }

    /// <summary>
    /// One execution's deadline and explicit cancellation. The first observed cause wins.
    /// Cancellation requests stopping; it never completes a termination fence or releases a lease.
    /// </summary>
    public sealed class ExecutionCancellationScope : IDisposable
    {
        readonly object gate = new object();
        readonly CancellationTokenSource execution = new CancellationTokenSource();
        readonly CancellationTokenSource deadline = new CancellationTokenSource();
        readonly CancellationTokenRegistration deadlineRegistration;
        readonly CancellationTokenRegistration externalRegistration;
        readonly CancellationTokenRegistration parentRegistration;
        readonly Func<DateTimeOffset> clock;
        readonly DateTimeOffset deadlineUtc;
        readonly IDisposable timer;
        ExecutionCancellationReason reason;
        bool disposed;

        public ExecutionCancellationScope(
            DateTimeOffset deadlineUtc,
            CancellationToken externalToken = default,
            Func<DateTimeOffset>? clock = null,
            Func<TimeSpan, Action, IDisposable>? schedule = null)
        {
            if (deadlineUtc == default) throw new ArgumentException("DeadlineUtc is required.", nameof(deadlineUtc));
            this.deadlineUtc = deadlineUtc;
            this.clock = clock ?? (() => DateTimeOffset.UtcNow);
            deadlineRegistration = deadline.Token.Register(() => Cancel(ExecutionCancellationReason.Deadline));
            externalRegistration = ExternalSource.Token.Register(() => Cancel(ExecutionCancellationReason.External));
            parentRegistration = externalToken.Register(() => Cancel(ExecutionCancellationReason.External));
            TimeSpan remaining = deadlineUtc - this.clock();
            if (remaining <= TimeSpan.Zero)
            {
                deadline.Cancel();
                timer = EmptyTimer.Instance;
            }
            else
            {
                timer = schedule != null
                    ? schedule(remaining, SignalDeadline)
                    : new DeadlineTimer(deadlineUtc, this.clock, SignalDeadline);
            }
        }

        /// <summary>Register this source with the host's RunCancellationRegistry.</summary>
        public CancellationTokenSource ExternalSource { get; } = new CancellationTokenSource();
        public CancellationToken Token => execution.Token;
        public ExecutionCancellationReason Reason { get { lock (gate) return reason; } }

        void SignalDeadline()
        {
            try { deadline.Cancel(); }
            catch (ObjectDisposedException) { }
        }

        void Cancel(ExecutionCancellationReason cause)
        {
            lock (gate)
            {
                if (disposed || reason != ExecutionCancellationReason.None) return;
                reason = cause;
            }
            try { execution.Cancel(); }
            catch (ObjectDisposedException) { }
            catch (AggregateException) { /* A consumer callback must not terminate a timer thread. */ }
        }

        /// <summary>Keep the observed effects and diagnostics while giving cancellation its stable cause.</summary>
        public ExecutionReport Normalize(ExecutionReport report)
        {
            if (report == null) throw new ArgumentNullException(nameof(report));
            if (clock() >= deadlineUtc) SignalDeadline();
            ExecutionCancellationReason cause = Reason;
            if (cause == ExecutionCancellationReason.None || !ExecutionStateMachine.IsTerminal(report.Status)) return report;
            bool timedOut = cause == ExecutionCancellationReason.Deadline;
            report.Status = timedOut ? ExecutionStatus.TimedOut : ExecutionStatus.Cancelled;
            report.ErrorCode = timedOut ? SkillErrorCodes.ExecutionTimedOut : SkillErrorCodes.ExecutionCancelled;
            report.InputRequest = null;
            return report;
        }

        public ExecutionReport CancelledReport(Guid runId) => Normalize(ExecutionReport.Fault(
            runId, ExecutionStatus.Cancelled, SkillErrorCodes.ExecutionCancelled));

        public void Dispose()
        {
            lock (gate)
            {
                if (disposed) return;
                disposed = true;
            }
            timer.Dispose();
            parentRegistration.Dispose();
            externalRegistration.Dispose();
            deadlineRegistration.Dispose();
            ExternalSource.Dispose();
            deadline.Dispose();
            execution.Dispose();
        }

        sealed class EmptyTimer : IDisposable
        {
            public static readonly EmptyTimer Instance = new EmptyTimer();
            public void Dispose() { }
        }

        // Timer's due time is bounded on .NET Framework. Re-arm long deadlines without firing early.
        sealed class DeadlineTimer : IDisposable
        {
            readonly object sync = new object();
            readonly DateTimeOffset expires;
            readonly Func<DateTimeOffset> clock;
            readonly Action elapsed;
            readonly Timer timer;
            bool stopped;

            public DeadlineTimer(DateTimeOffset expires, Func<DateTimeOffset> clock, Action elapsed)
            {
                this.expires = expires;
                this.clock = clock;
                this.elapsed = elapsed;
                timer = new Timer(_ => Tick(), null, Timeout.Infinite, Timeout.Infinite);
                Tick();
            }

            void Tick()
            {
                lock (sync)
                {
                    if (stopped) return;
                    double remaining = (expires - clock()).TotalMilliseconds;
                    if (remaining > 0)
                    {
                        timer.Change((int)Math.Min(Math.Ceiling(remaining), int.MaxValue), Timeout.Infinite);
                        return;
                    }
                }
                elapsed();
            }

            public void Dispose()
            {
                lock (sync)
                {
                    stopped = true;
                    timer.Dispose();
                }
            }
        }
    }
}
