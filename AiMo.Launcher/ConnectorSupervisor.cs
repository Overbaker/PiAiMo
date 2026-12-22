// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Runtime.Versioning;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Router;
using AiMo.Common.Localization;

namespace AiMo.Launcher
{
    [SupportedOSPlatform("windows")]
    sealed class ConnectorSupervisor : IDisposable
    {
        readonly Action onChanged;
        readonly Action<string> diagnostic;
        readonly object gate = new();
        readonly CancellationTokenSource lifetime = new();
        readonly SemaphoreSlim writing = new(1, 1);
        readonly ConcurrentDictionary<Guid, TaskCompletionSource<ConnectorLauncherMessage>> requests = new();
        ConnectorLauncherState state = new(ConnectorLauncherPhase.Failed, null, AiMo.Common.ProductConfig.CloudUrl, null, 0, "connector_package_missing");
        Process? process;
        int childPid;
        long sequence;
        int disposed;
        bool shutdownRequested;
        bool protocolFailed;

        public ConnectorSupervisor(Action onChanged, Action<string> diagnostic)
        { this.onChanged = onChanged; this.diagnostic = diagnostic; }
        public ConnectorLauncherState Snapshot { get { lock (gate) return state; } }
        public bool IsRunning => process != null && !process.HasExited;

        public void Start(string applicationRoot)
        {
            if (process != null) throw new InvalidOperationException(LauncherText.ConnectorAlreadyStarted);
            try
            {
                string root = Path.Combine(applicationRoot, "lib", "connector");
                using var document = JsonDocument.Parse(File.ReadAllText(Path.Combine(root, "launcher.json")));
                var config = document.RootElement;
                if (config.GetProperty("schemaVersion").GetString() != "aimo.connector.deployment/v1") throw new InvalidDataException();
                if (config.GetProperty("firstRun").GetString() != "browser-login") throw new InvalidDataException();
                string node = ResolveInside(root, config.GetProperty("nodePath").GetString()!);
                string entry = ResolveInside(root, config.GetProperty("entryPoint").GetString()!);
                string origin = config.GetProperty("cloudUrl").GetString()!;
                if (!Uri.TryCreate(origin, UriKind.Absolute, out var url) || url.Scheme != "https" || url.UserInfo.Length != 0
                    || url.Query.Length != 0 || url.Fragment.Length != 0 || url.AbsolutePath != "/") throw new InvalidDataException();
                if (!File.Exists(node) || !File.Exists(entry)) throw new FileNotFoundException();
                var info = new ProcessStartInfo(node)
                {
                    WorkingDirectory = Path.GetDirectoryName(entry)!, UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                };
                info.Environment["AIMO_CONNECTOR_LOG_DIR"] = LauncherLog.OpenDefault().Directory;
                info.Environment["PATH"] = Environment.SystemDirectory + ";" + Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0")
                    + ";" + info.Environment["PATH"];
                foreach (string argument in new[] { entry, "managed", "--owner-pid", Environment.ProcessId.ToString(), "--cloud-url", origin })
                    info.ArgumentList.Add(argument);
                if (config.TryGetProperty("displayName", out var name) && name.GetString() is { Length: > 0 and <= 120 } label)
                { info.ArgumentList.Add("--display-name"); info.ArgumentList.Add(label); }
                var child = new Process { StartInfo = info };
                child.OutputDataReceived += (_, e) => OnOutput(child, e.Data);
                child.ErrorDataReceived += (_, e) =>
                {
                    // Show only fixed public codes, never raw stderr (which may contain secrets).
                    if (e.Data?.StartsWith("storage_acl_failed:", StringComparison.Ordinal) == true)
                        diagnostic(LauncherText.ConnectorStorageAclFailed);
                    if (e.Data?.StartsWith("connector_startup_failed:", StringComparison.Ordinal) == true)
                        diagnostic(LauncherText.ConnectorStartupFailed);
                };
                lock (gate) state = new(ConnectorLauncherPhase.Starting, null, origin, null, 0, null);
                child.Start(); process = child; childPid = child.Id;
                child.BeginOutputReadLine(); child.BeginErrorReadLine();
                _ = WatchExitAsync(child);
                _ = WatchStartupAsync();
            }
            catch (Exception error) when (error is IOException or JsonException or InvalidOperationException or ArgumentException or System.ComponentModel.Win32Exception)
            {
                SetFailure("connector_package_missing");
                diagnostic(LauncherText.ConnectorPackageMissing);
            }
        }

        static string ResolveInside(string root, string path)
        {
            if (Path.IsPathRooted(path)) throw new InvalidDataException();
            string full = Path.GetFullPath(Path.Combine(root, path));
            if (!full.StartsWith(Path.GetFullPath(root) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException();
            return full;
        }

        void OnOutput(Process child, string? line)
        {
            if (line == null || Volatile.Read(ref disposed) != 0 || protocolFailed) return;
            ConnectorLauncherMessage message;
            lock (gate)
            {
                if (!ConnectorLauncherProtocol.TryParse(line, childPid, Environment.ProcessId, sequence, out message))
                { protocolFailed = true; state = state with { Phase = ConnectorLauncherPhase.Failed, ErrorCode = "connector_protocol_invalid" }; }
                else
                {
                    sequence = message.Sequence;
                    if (message.State is { } next) state = next;
                }
            }
            if (message.Kind == "reply" && message.RequestId is Guid id && requests.TryRemove(id, out var completion)) completion.TrySetResult(message);
            onChanged();
        }

        async Task WatchStartupAsync()
        {
            try
            {
                await Task.Delay(TimeSpan.FromSeconds(25), lifetime.Token).ConfigureAwait(false);
                if (Interlocked.Read(ref sequence) == 0) SetFailure("connector_startup_timeout");
            }
            catch (OperationCanceledException) { }
        }

        async Task WatchExitAsync(Process child)
        {
            try
            {
                await child.WaitForExitAsync(lifetime.Token).ConfigureAwait(false);
                if (Snapshot.Phase != ConnectorLauncherPhase.External && !(shutdownRequested && child.ExitCode == 0)) SetFailure("connector_exited");
                foreach (var request in requests.Values) request.TrySetException(new IOException(LauncherText.ConnectorProcessExited));
            }
            catch (Exception error) when (error is OperationCanceledException or InvalidOperationException) { }
        }

        public Task<bool> CommandAsync(string action, TimeSpan timeout)
        {
            Guid id = Guid.NewGuid();
            return SendCommandAsync(ConnectorLauncherProtocol.Command(action, id), id, timeout);
        }

        public Task<bool> PairAsync(string pairingId, string pairingCode, TimeSpan timeout)
        {
            Guid id = Guid.NewGuid();
            return SendCommandAsync(ConnectorLauncherProtocol.PairCommand(id, pairingId, pairingCode), id, timeout);
        }

        public string? DiagnosticsUnavailableReason { get; private set; }

        public async Task<bool> CollectDiagnosticsAsync(CancellationToken cancellationToken)
        {
            DiagnosticsUnavailableReason = null;
            using var budget = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token, cancellationToken);
            budget.CancelAfter(TimeSpan.FromSeconds(10));
            Guid id = Guid.NewGuid();
            var completion = new TaskCompletionSource<ConnectorLauncherMessage>(TaskCreationOptions.RunContinuationsAsynchronously);
            requests[id] = completion;
            try
            {
                Process? child = process;
                if (child == null || child.HasExited)
                { DiagnosticsUnavailableReason = "connector_not_running"; return false; }
                string command = JsonSerializer.Serialize(new
                { schemaVersion = ConnectorLauncherProtocol.Schema, requestId = id.ToString("D"), action = "collect_diagnostics" });
                await writing.WaitAsync(budget.Token).ConfigureAwait(false);
                try
                {
                    await child.StandardInput.WriteLineAsync(command.AsMemory(), budget.Token).ConfigureAwait(false);
                    await child.StandardInput.FlushAsync(budget.Token).ConfigureAwait(false);
                }
                finally { writing.Release(); }
                var reply = await completion.Task.WaitAsync(budget.Token).ConfigureAwait(false);
                DiagnosticsUnavailableReason = reply.Ok == true ? null : reply.ErrorCode ?? "connector_request_failed";
                return reply.Ok == true;
            }
            catch (OperationCanceledException)
            {
                cancellationToken.ThrowIfCancellationRequested();
                DiagnosticsUnavailableReason = lifetime.IsCancellationRequested ? "connector_stopped" : "connector_diagnostics_timeout";
                return false;
            }
            catch (Exception error) when (error is IOException or InvalidOperationException)
            { DiagnosticsUnavailableReason = "connector_request_failed"; return false; }
            finally { requests.TryRemove(id, out _); }
        }

        async Task<bool> SendCommandAsync(string command, Guid id, TimeSpan timeout)
        {
            using var budget = CancellationTokenSource.CreateLinkedTokenSource(lifetime.Token);
            budget.CancelAfter(timeout);
            Process? child = process;
            if (child == null || child.HasExited) return false;
            var completion = new TaskCompletionSource<ConnectorLauncherMessage>(TaskCreationOptions.RunContinuationsAsynchronously);
            requests[id] = completion;
            try
            {
                await writing.WaitAsync(budget.Token).ConfigureAwait(false);
                try { await child.StandardInput.WriteLineAsync(command).ConfigureAwait(false); await child.StandardInput.FlushAsync().ConfigureAwait(false); }
                finally { writing.Release(); }
                var reply = await completion.Task.WaitAsync(budget.Token).ConfigureAwait(false);
                if (reply.Ok != true) diagnostic(LauncherText.ConnectorRequestIncomplete);
                return reply.Ok == true;
            }
            catch (Exception error) when (error is IOException or InvalidOperationException or OperationCanceledException)
            { diagnostic(LauncherText.ConnectorRequestUnconfirmed); return false; }
            finally { requests.TryRemove(id, out _); }
        }

        public async Task<bool> StopAsync(TimeSpan timeout)
        {
            Process? child = process;
            if (child == null || child.HasExited) return true;
            shutdownRequested = true;
            if (!await CommandAsync("shutdown", timeout).ConfigureAwait(false)) return child.HasExited;
            try { await child.WaitForExitAsync(lifetime.Token).WaitAsync(timeout).ConfigureAwait(false); return true; }
            catch (Exception error) when (error is OperationCanceledException or TimeoutException) { return false; }
        }

        void SetFailure(string code)
        { lock (gate) state = state with { Phase = ConnectorLauncherPhase.Failed, ErrorCode = code }; onChanged(); }
        public void Dispose()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;
            lifetime.Cancel();
            try { process?.StandardInput.Close(); } catch (Exception error) when (error is IOException or InvalidOperationException) { }
            process?.Dispose();
        }
    }
}
