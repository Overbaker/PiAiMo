// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.Versioning;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Router;
using AiMo.Common.Localization;

namespace AiMo.Launcher
{
    /// <summary>Owns only its child. Startup is a checked record; stopping uses inherited stdin.</summary>
    [SupportedOSPlatform("windows")]
    sealed class RouterSupervisor : IDisposable
    {
        static readonly TimeSpan ReadyBudget = TimeSpan.FromSeconds(25);
        readonly CancellationTokenSource lifetime = new();
        readonly RouterSupervisorModel model;
        readonly Action<string> onDiagnostic;
        readonly Action onChanged;
        readonly SemaphoreSlim stopGate = new(1, 1);
        Process? process;
        int disposed;

        RouterSupervisor(string pipeName, Action<string> onDiagnostic, Action onChanged)
        {
            model = new RouterSupervisorModel(Environment.ProcessId, pipeName);
            this.onDiagnostic = onDiagnostic;
            this.onChanged = onChanged;
        }

        public RouterSupervisorSnapshot Snapshot => model.Snapshot();

        public static RouterSupervisor Start(string exePath, string pipeName, Action<string> onDiagnostic, Action onChanged)
        {
            var supervisor = new RouterSupervisor(pipeName, onDiagnostic, onChanged);
            supervisor.Launch(exePath, pipeName);
            return supervisor;
        }

        void Launch(string exePath, string pipeName)
        {
            if (RouterPipeProbe.Exists(pipeName))
            {
                model.ObserveExternal();
                onDiagnostic(LauncherText.RouterOwnedElsewhere);
                onChanged();
                return;
            }
            if (!File.Exists(exePath))
            {
                model.ObserveFailure("exe_missing");
                onDiagnostic(LauncherText.RouterMissing);
                onChanged();
                return;
            }
            var info = new ProcessStartInfo(exePath)
            {
                WorkingDirectory = Path.GetDirectoryName(exePath)!, UseShellExecute = false,
                CreateNoWindow = true, RedirectStandardInput = true,
                RedirectStandardOutput = true, RedirectStandardError = true,
            };
            foreach (string argument in RouterStartSpec.ManagedArguments(Environment.ProcessId)) info.ArgumentList.Add(argument);
            var child = new Process { StartInfo = info, EnableRaisingEvents = true };
            child.OutputDataReceived += (_, e) => OnOutput(e.Data, true);
            child.ErrorDataReceived += (_, e) => OnOutput(e.Data, false);
            child.Exited += (_, _) => OnExited(child);
            try
            {
                child.Start();
                model.ObserveStarted(child.Id);
                process = child;
                child.BeginOutputReadLine();
                child.BeginErrorReadLine();
                _ = WatchStartupAsync();
            }
            catch (Exception error) when (error is Win32Exception or InvalidOperationException or PlatformNotSupportedException)
            {
                model.ObserveFailure("start_failed");
                onDiagnostic(LauncherText.RouterStartFailed(error.Message));
                try { child.StandardInput.Close(); }
                catch (Exception closeError) when (closeError is IOException or InvalidOperationException) { }
                child.Dispose();
                process = null;
            }
            onChanged();
        }

        void OnOutput(string? line, bool stdout)
        {
            if (Volatile.Read(ref disposed) != 0) return;
            if (line == null)
            {
                if (stdout) model.ObserveStdoutEof(); else model.ObserveStderrEof();
            }
            else if (stdout && RouterStartupProtocol.TryParse(line, out var record))
            {
                if (!model.ObserveStartup(record)) onDiagnostic(LauncherText.RouterIdentityMismatch);
                else if (record.FailureCode != null) onDiagnostic(LauncherText.RouterFailure(record.FailureCode));
            }
            else onDiagnostic(line.Length <= 2048 ? line : line[..2048] + "…");
            onChanged();
        }

        void OnExited(Process child)
        {
            if (Volatile.Read(ref disposed) != 0) return;
            try { model.ObserveExited(child.ExitCode); }
            catch (InvalidOperationException) { return; }
            onChanged();
        }

        async Task WatchStartupAsync()
        {
            try
            {
                await Task.Delay(ReadyBudget, lifetime.Token).ConfigureAwait(false);
                model.ObserveTimedOut();
                onChanged();
            }
            catch (OperationCanceledException) { }
        }

        public async Task<bool> StopAsync(TimeSpan timeout)
        {
            using var budget = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
            budget.CancelAfter(timeout);
            bool locked = false;
            try
            {
                await stopGate.WaitAsync(budget.Token).ConfigureAwait(false);
                locked = true;
                Process? child = process;
                if (child == null) return true;
                if (!child.HasExited)
                {
                    model.ObserveStopping();
                    onChanged();
                    try
                    {
                        await child.StandardInput.WriteLineAsync(RouterStartSpec.ShutdownCommand).ConfigureAwait(false);
                        await child.StandardInput.FlushAsync().ConfigureAwait(false);
                    }
                    catch (IOException) { }
                }
                await child.WaitForExitAsync(budget.Token).ConfigureAwait(false);
                model.ObserveExited(child.ExitCode);
                onChanged();
                return true;
            }
            catch (OperationCanceledException)
            {
                onDiagnostic(LauncherText.RouterShutdownPending);
                return false;
            }
            catch (Exception error) when (error is IOException or InvalidOperationException)
            {
                onDiagnostic(LauncherText.RouterShutdownUnconfirmed);
                return false;
            }
            finally { if (locked) stopGate.Release(); }
        }

        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;
            lifetime.Cancel();
            Process? child = process;
            process = null;
            if (child != null)
            {
                // EOF is owned control too. It never terminates a foreign Router or any host process.
                try { child.StandardInput.Close(); }
                catch (Exception error) when (error is IOException or InvalidOperationException) { }
                child.Dispose();
            }
            // In-flight continuations may still observe these synchronization objects.
        }
    }
}
