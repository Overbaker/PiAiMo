// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Router
{
    public enum RouterProcessStopReason
    {
        OwnerExited, StopRequested, ListenerFailed, StartupTimedOut, StartupFailed, OwnerUnavailable,
    }

    /// <summary>Coordinates observed startup/termination facts without touching pipes, processes or UI.</summary>
    public static class RouterProcessLifetime
    {
        public static async Task<RouterProcessStopReason> WaitAsync(
            Task ready, Task listenerFailure, Task owner, CancellationToken stop, Action onReady,
            TimeSpan startupTimeout)
        {
            ArgumentNullException.ThrowIfNull(ready);
            ArgumentNullException.ThrowIfNull(listenerFailure);
            ArgumentNullException.ThrowIfNull(owner);
            ArgumentNullException.ThrowIfNull(onReady);
            if (startupTimeout < TimeSpan.Zero || startupTimeout > TimeSpan.FromMinutes(5))
                throw new ArgumentOutOfRangeException(nameof(startupTimeout));
            using var timerLifetime = new CancellationTokenSource();
            Task timedOut = Task.Delay(startupTimeout, timerLifetime.Token);
            Task stopRequested = Task.Delay(Timeout.Infinite, stop);
            try
            {
                await Task.WhenAny(ready, listenerFailure, owner, stopRequested, timedOut).ConfigureAwait(false);
                if (stop.IsCancellationRequested) return RouterProcessStopReason.StopRequested;
                if (owner.IsCompleted) return OwnerReason(owner);
                if (listenerFailure.IsCompleted) return RouterProcessStopReason.ListenerFailed;
                if (!ready.IsCompleted) return RouterProcessStopReason.StartupTimedOut;
                try { await ready.ConfigureAwait(false); }
                catch { return RouterProcessStopReason.StartupFailed; }
                timerLifetime.Cancel();
                onReady();
                await Task.WhenAny(listenerFailure, owner, stopRequested).ConfigureAwait(false);
                if (listenerFailure.IsCompleted) return RouterProcessStopReason.ListenerFailed;
                return stop.IsCancellationRequested ? RouterProcessStopReason.StopRequested : OwnerReason(owner);
            }
            finally { timerLifetime.Cancel(); }
        }

        static RouterProcessStopReason OwnerReason(Task owner)
        {
            if (!owner.IsFaulted) return RouterProcessStopReason.OwnerExited;
            _ = owner.Exception;
            return RouterProcessStopReason.OwnerUnavailable;
        }
    }
}
