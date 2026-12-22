// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Threading;
using System.Threading.Tasks;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// Observable termination of a run: its producer has returned and every host-work ticket is closed.
    /// Cancellation, deadlines and report completion are deliberately not termination signals.
    /// </summary>
    public sealed class RunTerminationFence
    {
        readonly object gate = new object();
        readonly TaskCompletionSource<bool> completion =
            new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        bool producerReturned;
        int outstandingWork;

        public Task Completion => completion.Task;
        public bool IsCompleted => completion.Task.IsCompleted;

        /// <summary>Acquire before scheduling host work. Dispose only when it finished or cannot start.</summary>
        public IDisposable AcquireWork()
        {
            lock (gate)
            {
                if (producerReturned)
                    throw new InvalidOperationException("The run producer has already returned.");
                checked { outstandingWork++; }
                return new WorkTicket(this);
            }
        }

        public void CompleteProducer()
        {
            lock (gate)
            {
                producerReturned = true;
                CompleteIfTerminated();
            }
        }

        void CompleteWork()
        {
            lock (gate)
            {
                outstandingWork--;
                CompleteIfTerminated();
            }
        }

        void CompleteIfTerminated()
        {
            if (producerReturned && outstandingWork == 0)
                completion.TrySetResult(true);
        }

        sealed class WorkTicket : IDisposable
        {
            RunTerminationFence? owner;

            public WorkTicket(RunTerminationFence owner) => this.owner = owner;

            public void Dispose() => Interlocked.Exchange(ref owner, null)?.CompleteWork();
        }
    }
}
