// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Threading;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// Owns one scheduled host callback. Cancellation can close queued work only by making its
    /// future callback a no-op; started work keeps its ticket until actual completion is observed.
    /// </summary>
    public sealed class ScheduledWorkTicket
    {
        readonly IDisposable ticket;
        const int Queued = 0;
        const int Running = 1;
        const int Closed = 2;
        int state;

        public ScheduledWorkTicket(RunTerminationFence fence)
        {
            if (fence == null) throw new ArgumentNullException(nameof(fence));
            ticket = fence.AcquireWork();
        }

        public bool TryStart() => Interlocked.CompareExchange(ref state, Running, Queued) == Queued;

        public bool CancelBeforeStart()
        {
            if (Interlocked.CompareExchange(ref state, Closed, Queued) != Queued) return false;
            ticket.Dispose();
            return true;
        }

        /// <summary>An earlier, unrelated solution end cannot close a ticket that has not started.</summary>
        public void Complete()
        {
            if (Interlocked.CompareExchange(ref state, Closed, Running) == Running)
                ticket.Dispose();
        }
    }
}
