// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
#if NET8_0_OR_GREATER
using System;

namespace AiMo.Common.Router
{
    internal enum RouterSupervisorPhase { Starting, Ready, External, Stopping, Stopped, Failed }
    internal readonly record struct RouterSupervisorSnapshot(RouterSupervisorPhase Phase, string? FailureCode, int ChildProcessId, int? ExitCode);
    internal readonly record struct RouterSupervisorObservations(int OwnerProcessId, string PipeName, int ChildProcessId,
        int? ExitCode, bool StdoutEnded, bool StderrEnded, bool External, bool Stopping,
        string? FailureCode, RouterStartupRecord? Startup);

    internal static class RouterSupervisorDecision
    {
        public static RouterSupervisorSnapshot Decide(RouterSupervisorObservations observations)
        {
            RouterSupervisorPhase phase;
            string? code = observations.FailureCode;
            var startup = observations.Startup;
            if (observations.External) phase = RouterSupervisorPhase.External;
            else if (code != null) phase = RouterSupervisorPhase.Failed;
            else if (startup is { } record && (observations.OwnerProcessId <= 0 || !RouterStartupProtocol.Matches(record,
                observations.ChildProcessId, observations.OwnerProcessId, observations.PipeName)))
            { phase = RouterSupervisorPhase.Failed; code = "startup_identity_mismatch"; }
            else if (startup?.State == "failed") { phase = RouterSupervisorPhase.Failed; code = startup.Value.FailureCode; }
            else if (observations.ExitCode.HasValue)
            {
                if (!observations.StdoutEnded || !observations.StderrEnded) phase = RouterSupervisorPhase.Stopping;
                else if (observations.ExitCode == 0 && startup?.State == "existing") phase = RouterSupervisorPhase.External;
                else if (observations.ExitCode == 0 && (startup?.State == "ready" || observations.Stopping)) phase = RouterSupervisorPhase.Stopped;
                else { phase = RouterSupervisorPhase.Failed; code = observations.ExitCode == 0 ? "startup_record_missing" : "process_exited"; }
            }
            else if (observations.Stopping) phase = RouterSupervisorPhase.Stopping;
            else if (startup?.State == "ready") phase = RouterSupervisorPhase.Ready;
            else phase = RouterSupervisorPhase.Starting;
            return new(phase, code, observations.ChildProcessId, observations.ExitCode);
        }
    }

    /// <summary>Reduces child events without querying processes, pipes, clocks or UI.</summary>
    internal sealed class RouterSupervisorModel
    {
        readonly object gate = new();
        readonly int ownerPid;
        readonly string pipeName;
        int childPid;
        int? exitCode;
        bool stdoutEnded, stderrEnded, external, stopping;
        string? failure;
        RouterStartupRecord? startup;

        public RouterSupervisorModel(int ownerPid, string pipeName)
        {
            if (ownerPid <= 0) throw new ArgumentOutOfRangeException(nameof(ownerPid));
            ArgumentException.ThrowIfNullOrWhiteSpace(pipeName);
            this.ownerPid = ownerPid; this.pipeName = pipeName;
        }
        public void ObserveStarted(int pid)
        {
            if (pid <= 0) throw new ArgumentOutOfRangeException(nameof(pid));
            lock (gate)
                if (childPid != 0 && childPid != pid) failure ??= "child_identity_changed";
                else childPid = pid;
        }
        public void ObserveExternal() { lock (gate) external = true; }
        public void ObserveFailure(string code) { lock (gate) failure ??= code; }
        public void ObserveExited(int code) { lock (gate) exitCode ??= code; }
        public void ObserveStdoutEof() { lock (gate) stdoutEnded = true; }
        public void ObserveStderrEof() { lock (gate) stderrEnded = true; }
        public void ObserveStopping() { lock (gate) if (!external) stopping = true; }
        public void ObserveTimedOut()
        {
            lock (gate) if (!external && !exitCode.HasValue && startup == null) failure ??= "startup_timeout";
        }
        public bool ObserveStartup(RouterStartupRecord record)
        {
            lock (gate)
            {
                if (!RouterStartupProtocol.Matches(record, childPid, ownerPid, pipeName))
                { failure ??= "startup_identity_mismatch"; return false; }
                if (startup is { } previous && previous.State != record.State
                    && !(previous.State == "ready" && record.State == "failed"))
                { failure ??= "startup_protocol_invalid"; return false; }
                startup = record;
                if (record.State == "failed") failure ??= record.FailureCode;
                return true;
            }
        }
        public RouterSupervisorSnapshot Snapshot()
        {
            lock (gate)
                return RouterSupervisorDecision.Decide(new(ownerPid, pipeName, childPid, exitCode,
                    stdoutEnded, stderrEnded, external, stopping, failure, startup));
        }
    }
}
#endif
