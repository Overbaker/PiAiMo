// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.Versioning;
using System.Security.Principal;
using Microsoft.Win32;
using AiMo.Common.Localization;

namespace AiMo.Launcher
{
    /// <summary>
    /// Desktop and Start Menu shortcuts created by the Launcher itself, as the signed-in user.
    ///
    /// Setup runs elevated and deliberately refuses to write into user-controlled folders it cannot fully trust
    /// (OneDrive-backed or redirected Desktops, extra writers on the profile), so on managed machines it often
    /// skips them. The Launcher runs with the user's own ordinary token: whatever that user can write, it may
    /// write, and there is no elevated process to redirect. It refuses to run elevated, because an elevated
    /// Launcher would own the Router pipe and would write another profile's folders.
    /// </summary>
    [SupportedOSPlatform("windows")]
    internal static class LauncherShortcuts
    {
        internal const string FileName = "AiMo.lnk";

        internal static bool IsElevated()
        {
            using var identity = WindowsIdentity.GetCurrent();
            return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
        }

        internal static string CurrentUserSid()
        {
            using var identity = WindowsIdentity.GetCurrent();
            return identity.User?.Value ?? throw new System.Security.SecurityException(LauncherText.CurrentUserSidUnknown);
        }

        const int RunAsUserFlag = 0x00002000;

        /// <summary>
        /// Whether this process belongs to the account that owns the desktop shell of its session: true or false when
        /// known, null when the shell or its token cannot be read (no Explorer, a restarting or replaced shell). Under
        /// over-the-shoulder UAC a hand-off from the elevated Setup can land on the administrator's account; such a
        /// Launcher would own the Router pipe for the wrong user, so a confirmed mismatch must not start.
        /// </summary>
        internal static bool? IsDesktopUser()
        {
            IntPtr shell = GetShellWindow();
            if (shell == IntPtr.Zero || GetWindowThreadProcessId(shell, out uint pid) == 0) return null;
            IntPtr process = OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, pid);
            if (process == IntPtr.Zero) return null;
            try
            {
                if (!OpenProcessToken(process, 0x0008 /* TOKEN_QUERY */, out IntPtr token)) return null;
                try
                {
                    using var owner = new WindowsIdentity(token);
                    using var self = WindowsIdentity.GetCurrent();
                    return owner.User == null ? null : owner.User.Equals(self.User);
                }
                finally { CloseHandle(token); }
            }
            finally { CloseHandle(process); }
        }

        /// <summary>Creates or refreshes both shortcuts; returns one human-readable line per folder.</summary>
        internal static IReadOnlyList<string> Ensure(string launcher)
        {
            if (IsElevated()) throw new InvalidOperationException(LauncherText.ShortcutsRequireRegularUser);
            launcher = Path.GetFullPath(launcher);
            using var gate = new System.Threading.Mutex(false, AiMo.Common.LauncherUserMutexNames.Shortcuts(CurrentUserSid()));
            if (!Acquire(gate)) return new[] { LauncherText.ShortcutsBusy };
            try
            {
                var results = new List<string>();
                foreach (var (folder, label) in new[] { (Environment.SpecialFolder.DesktopDirectory, LauncherText.Desktop), (Environment.SpecialFolder.Programs, LauncherText.StartMenu) })
                {
                    try
                    {
                        string directory = Environment.GetFolderPath(folder, Environment.SpecialFolderOption.Create);
                        if (string.IsNullOrEmpty(directory)) { results.Add(LauncherText.ShortcutFolderMissing(label)); continue; }
                        string path = Path.Combine(directory, FileName);
                        if (File.Exists(path))
                        {
                            var (target, arguments) = Describe(path);
                            bool ours = target != null && string.Equals(Path.GetFileName(target), "AiMo.Launcher.exe", StringComparison.OrdinalIgnoreCase);
                            // Anything not positively an AiMo Launcher link (an empty target included) belongs to the user.
                            if (!ours) { results.Add(LauncherText.ShortcutOtherProgram(label, path)); continue; }
                            if (string.Equals(Path.GetFullPath(target!), launcher, StringComparison.OrdinalIgnoreCase) && arguments.Length == 0 && !RunsAsAdministrator(path))
                            { results.Add(LauncherText.ShortcutExists(label, path)); continue; }
                        }
                        Replace(path, launcher);
                        results.Add(LauncherText.ShortcutCreated(label, path));
                    }
                    catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.Runtime.InteropServices.COMException)
                    { results.Add(LauncherText.ShortcutFailed(label, error.Message)); }
                }
                return results;
            }
            finally { gate.ReleaseMutex(); }
        }

        /// <summary>True only when this thread owns the mutex (an abandoned one is owned too); a timeout proceeds nowhere.</summary>
        internal static bool Acquire(System.Threading.Mutex gate)
        {
            try { return gate.WaitOne(TimeSpan.FromSeconds(30)); }
            catch (System.Threading.AbandonedMutexException) { return true; }
        }

        internal static bool Failed(IEnumerable<string> results) { foreach (var line in results) if (!line.Contains(LauncherText.ShortcutCreatedMarker) && !line.Contains(LauncherText.ShortcutExistsMarker)) return true; return false; }

        static bool RunsAsAdministrator(string path)
        {
            byte[] bytes = File.ReadAllBytes(path);
            return bytes.Length >= 0x18 && (BitConverter.ToInt32(bytes, 0x14) & RunAsUserFlag) != 0;
        }

        static (string? Target, string Arguments) Describe(string path)
        {
            dynamic link = Shell().CreateShortcut(path);
            string target = link.TargetPath, arguments = link.Arguments;
            return (string.IsNullOrEmpty(target) ? null : target, arguments ?? "");
        }

        /// <summary>A fresh link written beside the old one and moved over it, so no property of an old link survives.</summary>
        static void Replace(string path, string launcher)
        {
            string temporary = Path.Combine(Path.GetDirectoryName(path)!, "AiMo." + Guid.NewGuid().ToString("N") + ".tmp.lnk");
            try
            {
                dynamic link = Shell().CreateShortcut(temporary);
                link.TargetPath = launcher;
                link.Arguments = "";
                link.WorkingDirectory = Path.GetDirectoryName(launcher);
                link.IconLocation = launcher + ",0";
                link.Description = LauncherText.ProductName;
                link.Save();
                if (RunsAsAdministrator(temporary)) throw new IOException(LauncherText.ShortcutAdministratorInvalid);
                File.Move(temporary, path, overwrite: true);
            }
            finally { if (File.Exists(temporary)) File.Delete(temporary); }
        }

        [System.Runtime.InteropServices.DllImport("user32.dll")] static extern IntPtr GetShellWindow();
        [System.Runtime.InteropServices.DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
        [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
        [System.Runtime.InteropServices.DllImport("advapi32.dll", SetLastError = true)] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [System.Runtime.InteropServices.DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

        static dynamic Shell() => Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell") ?? throw new IOException(LauncherText.ScriptHostUnavailable))!;

    }

    /// <summary>
    /// The finish-page choices of the elevated Setup, handed to the first Launcher the desktop user starts. Setup
    /// writes them under HKLM (only administrators can), starts the Launcher through explorer.exe so it runs with
    /// the desktop user's token, and the Launcher records the request as handled under that user's HKCU. The HKCU
    /// mark is cooperative de-duplication, not a security boundary: the request only carries two flags. A request is
    /// only honoured for ten minutes after Setup wrote it.
    /// </summary>
    [SupportedOSPlatform("windows")]
    internal sealed record SetupRequest(string Id, bool CreateShortcuts, bool Launch)
    {
        const string MachineKey = @"Software\AiMo\LauncherRequest", UserKey = @"Software\AiMo\Launcher";
        static readonly TimeSpan Validity = TimeSpan.FromMinutes(10);

        /// <summary>
        /// Whether Setup left a fresh request (HKLM only; the per-user marker is not consulted), so a failure to
        /// read or write the user's marker can never switch off the startup identity guard.
        /// </summary>
        internal static bool Fresh()
        {
            try
            {
                using var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64).OpenSubKey(MachineKey);
                return machine != null && Valid(machine, out _);
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.Security.SecurityException) { return false; }
        }

        static bool Valid(RegistryKey machine, out string id)
        {
            id = machine.GetValue("Id") as string ?? "";
            if (id.Length is 0 or > 64) return false;
            return machine.GetValue("CreatedUtc") is string created && DateTime.TryParse(created, null, System.Globalization.DateTimeStyles.AdjustToUniversal | System.Globalization.DateTimeStyles.AssumeUniversal, out var at)
                && DateTime.UtcNow - at <= Validity && at - DateTime.UtcNow <= TimeSpan.FromMinutes(1);
        }

        /// <summary>Claims the fresh request for this user (serialized, re-read under the gate).</summary>
        internal static SetupRequest? TakePending()
        {
            using var gate = new System.Threading.Mutex(false, AiMo.Common.LauncherUserMutexNames.SetupRequest(LauncherShortcuts.CurrentUserSid()));
            if (!LauncherShortcuts.Acquire(gate)) return null;
            try { return Claim(); }
            finally { gate.ReleaseMutex(); }
        }

        static SetupRequest? Claim()
        {
            try
            {
                using var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64).OpenSubKey(MachineKey);
                if (machine == null || !Valid(machine, out string id)) return null;
                using var user = Registry.CurrentUser.CreateSubKey(UserKey);
                if (user.GetValue("HandledRequest") as string == id) return null;
                user.SetValue("HandledRequest", id);
                return new SetupRequest(id, Flag(machine, "CreateShortcuts"), Flag(machine, "Launch"));
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.Security.SecurityException) { return null; }
        }

        static bool Flag(RegistryKey key, string name) => key.GetValue(name) is int value && value == 1;
    }
}
