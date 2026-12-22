// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32;
using Newtonsoft.Json;

namespace AiMo.Setup
{
    /// <summary>
    /// Desktop and Start Menu shortcuts for the Windows user who is actually signed in.
    ///
    /// Setup runs elevated. With over-the-shoulder UAC the elevated account is an administrator,
    /// not the person at the desktop, so "current user" folders and HKCU belong to the wrong
    /// profile. The signed-in user is the owner of explorer.exe in this session, and that user's
    /// folders come from HKU\&lt;SID&gt; and ProfileList, never from this process's environment.
    ///
    /// The Router's pipe is ACL'd to the account that starts it, so these shortcuts must start the
    /// Launcher as that ordinary user: they never carry "run as administrator", and Setup never
    /// launches AiMo itself.
    ///
    /// Writing elevated into a folder the user controls is the classic redirection trap, so:
    /// - no reparse point anywhere in the path;
    /// - a folder that only that user, SYSTEM, Administrators or TrustedInstaller can write;
    /// - bytes written to a CreateNew temporary and moved without overwrite, never through an
    ///   existing name;
    /// - an existing file is replaced only when it is byte-identical to one Setup recorded;
    /// - the shortcut is handed to the user as owner;
    /// - no folder DACL is ever changed.
    ///
    /// This runs after the product transaction committed and is not part of it: failure leaves a
    /// complete installation and prints the Launcher path.
    /// </summary>
    internal static class UserShortcuts
    {
        private const string TrustedInstaller = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
        private const int RunAsUserFlag = 0x00002000;

        private sealed class Entry { public string Sid = ""; public string Path = ""; public string Sha256 = ""; public string Destination = ""; }
        private sealed class Record { public string SchemaVersion = "aimo.setup-user-shortcuts/v1"; public List<Entry> Entries = new List<Entry>(); }

        /// <summary>0 when both shortcuts are in place; 21 when any was skipped (installation still succeeded).</summary>
        internal static int Publish(string destination)
        {
            destination = Files.CheckPath(destination);
            string launcher = Files.CheckPath(Path.Combine(destination, "AiMo.Launcher.exe"));
            Files.AuditInstalled(destination);
            SecurityIdentifier? user;
            try { user = SignedInUser(); }
            catch (Exception error) when (error is ManagementException || error is COMException || error is Win32Exception || error is UnauthorizedAccessException)
            { user = null; Console.WriteLine("user_shortcuts_skipped: signed-in user unavailable; " + error.Message); }
            if (user == null) { Console.WriteLine("Start AiMo with your normal Windows account from " + launcher); return 21; }
            byte[] desired = BuildShortcut(destination, launcher);
            var record = Load();
            bool complete = true;
            foreach (string folder in new[] { "Desktop", "Programs" })
            {
                try
                {
                    string directory = UserFolder(user, folder);
                    CheckUserFolder(directory, user);
                    string path = Files.CheckPath(Path.Combine(directory, "AiMo.lnk"));
                    Place(path, desired, user, record, destination);
                    Console.WriteLine("User shortcut ready: " + path);
                }
                catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.Security.SecurityException || error is InvalidOperationException)
                {
                    complete = false;
                    Console.WriteLine("user_shortcut_skipped: " + folder + "; " + error.Message);
                }
            }
            Save(record);
            if (!complete) Console.WriteLine("Start AiMo with your normal Windows account from " + launcher);
            return complete ? 0 : 21;
        }

        /// <summary>After a committed uninstall: delete only shortcuts still byte-identical to what Setup wrote.</summary>
        internal static void Remove(string destination)
        {
            try
            {
                destination = Files.CheckPath(destination);
                var record = Load();
                foreach (var entry in record.Entries.Where(e => string.Equals(e.Destination, destination, StringComparison.OrdinalIgnoreCase)).ToArray())
                {
                    try
                    {
                        string path = Files.CheckPath(entry.Path);
                        if (File.Exists(path) && Sha256(File.ReadAllBytes(path)) == entry.Sha256) File.Delete(path);
                        else if (File.Exists(path)) Console.WriteLine("User shortcut changed by its owner and preserved: " + path);
                        record.Entries.Remove(entry);
                    }
                    catch (Exception error) when (error is IOException || error is UnauthorizedAccessException)
                    { Console.WriteLine("User shortcut preserved: " + entry.Path + "; " + error.Message); }
                }
                Save(record);
            }
            catch (Exception error) { Console.WriteLine("user_shortcut_cleanup_pending: " + error.Message); }
        }

        [DllImport("kernel32.dll")] private static extern uint WTSGetActiveConsoleSessionId();

        private static SecurityIdentifier? SignedInUser()
        {
            // An elevated interactive install runs in the user's session. Managed deployments (MSI under Intune/SCCM,
            // or the MSI service itself) run as SYSTEM in session 0, where the person at the console is in the active
            // console session instead.
            int session = Process.GetCurrentProcess().SessionId;
            if (session == 0) { uint console = WTSGetActiveConsoleSessionId(); if (console == 0xFFFFFFFF) { Console.WriteLine("user_shortcuts_skipped: no active console session"); return null; } session = (int)console; }
            var owners = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            // Handle is the key property: without it the returned objects have no path and GetOwnerSid throws InvalidOperationException.
            using (var search = new ManagementObjectSearcher("SELECT Handle, ProcessId, SessionId FROM Win32_Process WHERE Name = 'explorer.exe'"))
                foreach (ManagementObject process in search.Get())
                    using (process)
                    {
                        if (Convert.ToInt32(process["SessionId"]) != session) continue;
                        using (var result = process.InvokeMethod("GetOwnerSid", null, null))
                            if (result != null && Convert.ToInt32(result["ReturnValue"]) == 0 && result["Sid"] is string sid) owners.Add(sid);
                    }
            if (owners.Count != 1) { Console.WriteLine("user_shortcuts_skipped: expected one desktop shell owner in this session, found " + owners.Count); return null; }
            var user = new SecurityIdentifier(owners.First());
            if (user.IsWellKnown(WellKnownSidType.LocalSystemSid) || user.IsWellKnown(WellKnownSidType.LocalServiceSid) || user.IsWellKnown(WellKnownSidType.NetworkServiceSid))
            { Console.WriteLine("user_shortcuts_skipped: the desktop shell is not running as an interactive user"); return null; }
            return user;
        }

        private static string UserFolder(SecurityIdentifier user, string name)
        {
            string? profile;
            using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            using (var entry = machine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\" + user.Value))
                profile = entry?.GetValue("ProfileImagePath") as string;
            if (string.IsNullOrEmpty(profile)) throw new IOException("No profile is registered for the signed-in user.");
            string? raw;
            using (var users = RegistryKey.OpenBaseKey(RegistryHive.Users, RegistryView.Registry64))
            using (var folders = users.OpenSubKey(user.Value + @"\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders"))
                raw = folders?.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
            if (string.IsNullOrEmpty(raw)) throw new IOException("The signed-in user's " + name + " folder is not registered.");
            // Expand only the user's own profile variable: this process's environment belongs to the
            // elevated account and would point at the wrong profile.
            string expanded = System.Text.RegularExpressions.Regex.Replace(raw!, "%USERPROFILE%", profile!.Replace("$", "$$"), System.Text.RegularExpressions.RegexOptions.IgnoreCase);
            if (expanded.Contains("%")) throw new IOException("The signed-in user's " + name + " folder uses an unsupported variable: " + raw);
            return Files.CheckPath(expanded);
        }

        private static void CheckUserFolder(string directory, SecurityIdentifier user)
        {
            if (!Directory.Exists(directory)) throw new IOException("Folder does not exist: " + directory);
            var acl = Directory.GetAccessControl(directory, AccessControlSections.Access | AccessControlSections.Owner);
            var trusted = new HashSet<string> { user.Value, "S-1-5-18", "S-1-5-32-544", TrustedInstaller };
            string owner = acl.GetOwner(typeof(SecurityIdentifier)).Value;
            if (!trusted.Contains(owner)) throw new IOException("Folder has an unexpected owner: path=" + directory + "; owner=" + owner);
            const FileSystemRights writes = FileSystemRights.Write | FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
            foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier)))
            {
                string sid = rule.IdentityReference.Value;
                if (rule.AccessControlType != AccessControlType.Allow || (rule.FileSystemRights & writes) == 0 || trusted.Contains(sid)) continue;
                if ((sid == "S-1-3-0" || sid == "S-1-3-4") && (rule.PropagationFlags & PropagationFlags.InheritOnly) != 0) continue;
                throw new IOException("Folder is writable by another principal: path=" + directory + "; sid=" + sid);
            }
        }

        private static byte[] BuildShortcut(string destination, string launcher)
        {
            string scratch = Files.NewScratch();
            object shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell")!)!;
            object? shortcut = null;
            try
            {
                string candidate = Path.Combine(scratch, "AiMo.lnk");
                var set = System.Reflection.BindingFlags.SetProperty;
                shortcut = shell.GetType().InvokeMember("CreateShortcut", System.Reflection.BindingFlags.InvokeMethod, null, shell, new object[] { candidate });
                shortcut!.GetType().InvokeMember("TargetPath", set, null, shortcut, new object[] { launcher });
                shortcut.GetType().InvokeMember("WorkingDirectory", set, null, shortcut, new object[] { destination });
                shortcut.GetType().InvokeMember("IconLocation", set, null, shortcut, new object[] { launcher + ",0" });
                shortcut.GetType().InvokeMember("Description", set, null, shortcut, new object[] { "AiMo" });
                shortcut.GetType().InvokeMember("Save", System.Reflection.BindingFlags.InvokeMethod, null, shortcut, null);
                byte[] bytes = File.ReadAllBytes(candidate);
                // Shell link header: 0x4C header size, LinkFlags at 0x14. The router must run as the user.
                if (bytes.Length < 0x4C || BitConverter.ToInt32(bytes, 0) != 0x4C) throw new IOException("Shortcut header is not a shell link.");
                if ((BitConverter.ToInt32(bytes, 0x14) & RunAsUserFlag) != 0) throw new IOException("Shortcut must not request administrator rights.");
                return bytes;
            }
            finally { if (shortcut != null) Marshal.FinalReleaseComObject(shortcut); Marshal.FinalReleaseComObject(shell); Files.Cleanup(scratch); }
        }

        private static void Place(string path, byte[] desired, SecurityIdentifier user, Record record, string destination)
        {
            string hash = Sha256(desired);
            var ours = record.Entries.Where(e => string.Equals(e.Path, path, StringComparison.OrdinalIgnoreCase)).ToList();
            if (File.Exists(path))
            {
                string current = Sha256(File.ReadAllBytes(path));
                if (current != hash && !ours.Any(e => e.Sha256 == current))
                    throw new IOException("An existing AiMo.lnk was not created by Setup and is preserved: " + path);
            }
            else if (Directory.Exists(path)) throw new IOException("A folder occupies the shortcut name: " + path);
            if (!File.Exists(path) || Sha256(File.ReadAllBytes(path)) != hash)
            {
                string temporary = Files.CheckPath(path + "." + Guid.NewGuid().ToString("N") + ".tmp");
                using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough))
                { output.Write(desired, 0, desired.Length); output.Flush(true); }
                try
                {
                    GiveToUser(temporary, user);
                    // Delete removes a name, never a link target; Move never overwrites.
                    if (File.Exists(path)) { Files.CheckPath(path); File.Delete(path); }
                    File.Move(temporary, path);
                }
                finally { if (File.Exists(temporary)) File.Delete(temporary); }
                if (Sha256(File.ReadAllBytes(Files.CheckPath(path))) != hash) throw new IOException("Shortcut changed during publication: " + path);
            }
            else GiveToUser(path, user);
            record.Entries.RemoveAll(e => string.Equals(e.Path, path, StringComparison.OrdinalIgnoreCase));
            record.Entries.Add(new Entry { Sid = user.Value, Path = path, Sha256 = hash, Destination = destination });
        }

        /// <summary>Owner = the user; the DACL stays inherited from the user's own folder.</summary>
        private static void GiveToUser(string path, SecurityIdentifier user)
        {
            try
            {
                Privilege.Enable("SeRestorePrivilege");
                var acl = File.GetAccessControl(path, AccessControlSections.Owner);
                acl.SetOwner(user);
                File.SetAccessControl(path, acl);
            }
            catch (Exception error) when (error is UnauthorizedAccessException || error is InvalidOperationException || error is Win32Exception || error is IOException)
            { Console.WriteLine("setup_warning: shortcut owner left as administrators (the user can still remove it); " + error.Message); }
        }

        private static string RecordPath()
        {
            // Creates/verifies the administrator-only AiMo\Installer state folder.
            JournalStorage.Open(true);
            return Files.CheckPath(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "AiMo", "Installer", "user-shortcuts.json"));
        }

        private static Record Load()
        {
            string path = RecordPath();
            if (!File.Exists(path)) return new Record();
            var record = JsonConvert.DeserializeObject<Record>(File.ReadAllText(path), new JsonSerializerSettings { MissingMemberHandling = MissingMemberHandling.Error });
            if (record == null || record.SchemaVersion != "aimo.setup-user-shortcuts/v1") throw new IOException("Unrecognized user shortcut record.");
            return record;
        }

        /// <summary>Administrator/SYSTEM-only, set at creation, then moved over the previous record.</summary>
        private static void Save(Record record)
        {
            string path = RecordPath();
            if (record.Entries.Count == 0) { if (File.Exists(path)) File.Delete(path); return; }
            var acl = new FileSecurity(); acl.SetAccessRuleProtection(true, false);
            acl.SetOwner(new SecurityIdentifier("S-1-5-32-544"));
            foreach (string sid in new[] { "S-1-5-18", "S-1-5-32-544" })
                acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid), FileSystemRights.FullControl, AccessControlType.Allow));
            string temporary = Files.CheckPath(path + "." + Guid.NewGuid().ToString("N") + ".tmp");
            byte[] bytes = Encoding.UTF8.GetBytes(JsonConvert.SerializeObject(record, Formatting.Indented));
            using (var output = new FileStream(temporary, FileMode.CreateNew, FileSystemRights.FullControl, FileShare.None, 4096, FileOptions.WriteThrough, acl))
            { output.Write(bytes, 0, bytes.Length); output.Flush(true); }
            if (File.Exists(path)) File.Replace(temporary, path, null); else File.Move(temporary, path);
        }

        private static string Sha256(byte[] bytes)
        {
            using (var hash = SHA256.Create()) return BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
        }

        private static class Privilege
        {
            [StructLayout(LayoutKind.Sequential)] private struct Luid { public uint Low; public int High; }
            [StructLayout(LayoutKind.Sequential)] private struct TokenPrivileges { public int Count; public Luid Luid; public int Attributes; }
            [DllImport("advapi32.dll", SetLastError = true)] private static extern bool OpenProcessToken(IntPtr process, int access, out IntPtr token);
            [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] private static extern bool LookupPrivilegeValue(string? system, string name, out Luid luid);
            [DllImport("advapi32.dll", SetLastError = true)] private static extern bool AdjustTokenPrivileges(IntPtr token, bool disableAll, ref TokenPrivileges state, int length, IntPtr previous, IntPtr returned);
            [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);

            internal static void Enable(string name)
            {
                const int adjust = 0x20, query = 0x8, enabled = 0x2, notAllAssigned = 1300;
                if (!OpenProcessToken(Process.GetCurrentProcess().Handle, adjust | query, out IntPtr token)) throw new Win32Exception();
                try
                {
                    if (!LookupPrivilegeValue(null, name, out Luid luid)) throw new Win32Exception();
                    var state = new TokenPrivileges { Count = 1, Luid = luid, Attributes = enabled };
                    if (!AdjustTokenPrivileges(token, false, ref state, 0, IntPtr.Zero, IntPtr.Zero) || Marshal.GetLastWin32Error() == notAllAssigned)
                        throw new Win32Exception(Marshal.GetLastWin32Error());
                }
                finally { CloseHandle(token); }
            }
        }
    }
}
