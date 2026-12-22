// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Win32;
using Newtonsoft.Json.Linq;

namespace AiMo.Setup
{
    internal static class SandboxRuntime
    {
        private const string ProductKey = @"SOFTWARE\AiMoOutput";
        private const string Marker = "SandboxRuntimeInstalledByAiMo";
        private const int TimeoutMilliseconds = 300000;
        private const int OutputLimit = 65536;
        private static StreamWriter? log;

        // An explicit installer choice (drive page or /DRIVES=) replaces the policy; otherwise only a missing value gets C,D.
        internal static void InitializeAllowedWorkspaceDrives(string? chosen)
        {
            using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            using (var key = machine.CreateSubKey(ProductKey)!)
            {
                if (chosen != null)
                {
                    key.SetValue("AllowedWorkspaceDrives", chosen, RegistryValueKind.String);
                    key.Flush();
                    Log("AllowedWorkspaceDrives: installer choice " + chosen + " written.");
                    return;
                }
                if (key.GetValue("AllowedWorkspaceDrives", null, RegistryValueOptions.DoNotExpandEnvironmentNames) != null)
                {
                    Log("AllowedWorkspaceDrives: existing value preserved.");
                    return;
                }
                key.SetValue("AllowedWorkspaceDrives", "C,D", RegistryValueKind.String);
                key.Flush();
                Log("AllowedWorkspaceDrives: default C,D written.");
            }
        }

        internal static void Install(string destination)
        {
            var result = Run(destination, "sandbox-install");
            if (result["error"] != null || result["installed"]?.Type != JTokenType.Boolean ||
                result.Value<bool>("installed") != true || result["preexisting"]?.Type != JTokenType.Boolean)
                throw new IOException("Invalid sandbox-install response.");
            if (result.Value<bool>("preexisting")) return;
            using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            using (var key = machine.CreateSubKey(ProductKey)!)
            {
                key.SetValue(Marker, 1, RegistryValueKind.DWord);
                key.Flush();
            }
            Log("sandbox-install: ownership marker written.");
        }

        internal static void Uninstall(string destination)
        {
            try
            {
                using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
                using (var key = machine.OpenSubKey(ProductKey, true))
                {
                    if (key?.GetValue(Marker, null, RegistryValueOptions.DoNotExpandEnvironmentNames) == null) return;
                    try
                    {
                        // srt can only remove kept grants of the user running it.
                        // The owner's kept grants become harmless ACEs naming a deleted group SID.
                        var result = Run(destination, "sandbox-uninstall");
                        if (result["error"] != null) throw new IOException("sandbox-uninstall reported an error.");
                    }
                    finally
                    {
                        key.DeleteValue(Marker, false);
                        key.Flush();
                        Log("sandbox-uninstall: ownership marker deleted.");
                    }
                }
            }
            catch (Exception error) { Log("setup_warning: sandbox-uninstall; " + error.Message); }
        }

        private static JObject Run(string destination, string command)
        {
            string executable = Files.CheckPath(Path.Combine(destination, "lib", "connector", "runtime", "node.exe"));
            string entry = Files.CheckPath(Path.Combine(destination, "lib", "connector", "app", "apps", "connector", "dist", "main.js"));
            var stdout = new StringBuilder();
            var stderr = new StringBuilder();
            var timer = Stopwatch.StartNew();
            using (var process = new Process
            {
                StartInfo = new ProcessStartInfo(executable, Program.Quote(entry) + " local-agent " + command)
                {
                    WorkingDirectory = destination,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                },
            })
            {
                // Elevated: the caller's NODE_OPTIONS/NODE_PATH (or npm settings) could preload code before main.js.
                foreach (string name in new System.Collections.ArrayList(process.StartInfo.EnvironmentVariables.Keys))
                    if (name.StartsWith("NODE_", StringComparison.OrdinalIgnoreCase) || name.StartsWith("NPM_CONFIG_", StringComparison.OrdinalIgnoreCase))
                        process.StartInfo.EnvironmentVariables.Remove(name);
                bool started = false;
                try
                {
                    started = process.Start();
                    if (!started) throw new IOException("Cannot start sandbox CLI.");
                    Task output = Capture(process.StandardOutput, stdout);
                    Task errors = Capture(process.StandardError, stderr);
                    if (!process.WaitForExit(Remaining(timer)) ||
                        !Task.WaitAll(new[] { output, errors }, Remaining(timer)))
                        throw new TimeoutException("Sandbox CLI exceeded five minutes.");
                    Log(command + ": exit=" + process.ExitCode);
                    if (process.ExitCode != 0) throw new IOException("Sandbox CLI exited " + process.ExitCode + ".");
                    string json;
                    lock (stdout) json = stdout.ToString();
                    if (json.Length >= OutputLimit) throw new IOException("Sandbox CLI output was truncated.");
                    json = json.Trim();
                    if (json.IndexOfAny(new[] { '\r', '\n' }) >= 0)
                        throw new IOException("Sandbox CLI did not return one bounded JSON line.");
                    return JObject.Parse(json);
                }
                finally
                {
                    if (started)
                    {
                        // net48 has no Kill(entireProcessTree); srt-win descendants must not outlive Setup.
                        try { if (!process.HasExited) KillTree(process.Id); }
                        catch (Exception error) { Log(command + ": termination failed; " + error.Message); }
                    }
                    lock (stdout) Log(command + ": stdout=" + stdout);
                    lock (stderr) Log(command + ": stderr=" + stderr);
                }
            }
        }

        private static void KillTree(int id)
        {
            var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "taskkill.exe"), "/PID " + id + " /T /F");
            start.UseShellExecute = false; start.CreateNoWindow = true;
            using (var killer = Process.Start(start))
                if (killer == null || !killer.WaitForExit(30000)) throw new TimeoutException("taskkill did not finish.");
        }

        private static int Remaining(Stopwatch timer) =>
            (int)Math.Max(0, TimeoutMilliseconds - timer.ElapsedMilliseconds);

        private static async Task Capture(StreamReader reader, StringBuilder output)
        {
            await Task.Yield();
            var buffer = new char[4096];
            try
            {
                int count;
                while ((count = await reader.ReadAsync(buffer, 0, buffer.Length).ConfigureAwait(false)) != 0)
                    lock (output)
                    {
                        // Drain both pipes even after the retained diagnostic prefix is full.
                        int keep = Math.Min(count, OutputLimit - output.Length);
                        if (keep > 0) output.Append(buffer, 0, keep);
                    }
            }
            catch (ObjectDisposedException) { }
            catch (IOException) { }
        }

        internal static void Log(string message)
        {
            // nsExec's stack output is bounded; retain the transcript outside the product tree.
            try
            {
                if (log == null)
                {
                    if (JournalStorage.Open(false) == null) throw new IOException("Installer log directory is absent.");
                    string path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                        "AiMo", "Installer", "sandbox-" + Guid.NewGuid().ToString("N") + ".log");
                    // Open() checked administrator ownership and private ACLs on this parent.
                    log = new StreamWriter(new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.Read))
                    { AutoFlush = true };
                    Console.WriteLine("Sandbox setup log: " + path);
                }
                log.WriteLine(message);
            }
            catch (Exception) { /* Optional logging must not fail product installation. */ }
            try { Console.WriteLine(message); }
            catch (Exception) { }
        }
    }
}
