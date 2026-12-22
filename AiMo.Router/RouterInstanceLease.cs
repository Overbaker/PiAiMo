// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Router
{
    /// <summary>A named mutex stays on its owning thread while the Router awaits work elsewhere.</summary>
    public sealed class RouterInstanceLease : IDisposable
    {
        readonly ManualResetEventSlim release = new(false);
        readonly TaskCompletionSource<bool> acquired = new(TaskCreationOptions.RunContinuationsAsynchronously);
        readonly Thread owner;
        int disposed;

        RouterInstanceLease(string name)
        {
            owner = new Thread(() => Hold(name)) { IsBackground = true, Name = "AiMo.Router instance owner" };
            try { owner.Start(); }
            catch { release.Dispose(); throw; }
        }

        public static RouterInstanceLease? TryAcquire(string name)
        {
            ArgumentException.ThrowIfNullOrWhiteSpace(name);
            var lease = new RouterInstanceLease(name);
            try
            {
                if (lease.acquired.Task.GetAwaiter().GetResult()) return lease;
                lease.Dispose();
                return null;
            }
            catch { lease.Dispose(); throw; }
        }

        void Hold(string name)
        {
            try
            {
                using var mutex = new Mutex(false, name);
                bool owns;
                try { owns = mutex.WaitOne(TimeSpan.Zero); }
                catch (AbandonedMutexException) { owns = true; }
                acquired.TrySetResult(owns);
                if (!owns) return;
                try { release.Wait(); }
                finally { mutex.ReleaseMutex(); }
            }
            catch (Exception error) { acquired.TrySetException(error); }
        }

        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;
            release.Set();
            owner.Join();
            release.Dispose();
        }
    }
}
