// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Compile as a net48/x64 test utility. Never shipped as an installation command.
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Security.Cryptography;
using System.Threading;

internal static class SetupJournalProbe
{
    private const BindingFlags All = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.Instance;
    private static string recoverySeed;
    private static object Invoke(Type type, object target, string name, params object[] args)
    { return type.GetMethod(name, All).Invoke(target, args); }
    private static void Set(object target, string name, object value) { target.GetType().GetProperty(name, All).SetValue(target, value, null); }
    private static object Get(object target, string name) { return target.GetType().GetProperty(name, All).GetValue(target, null); }
    private static void Require(bool value, string message) { if (!value) throw new Exception(message); }

    private static void ExpectBlocked(Type native)
    {
        try { Invoke(native, null, "RequireNoInterruptedTransaction"); }
        catch (TargetInvocationException error)
        {
            var cause = error.InnerException;
            var field = cause.GetType().GetField("ExitCode", All);
            Require(field != null && (int)field.GetValue(cause) == 11, "Unexpected failure instead of blocked setup state");
            return;
        }
        throw new Exception("An incomplete/corrupt journal did not block setup");
    }

    private static void CheckAcl(string path)
    {
        FileSystemSecurity acl = Directory.Exists(path) ? (FileSystemSecurity)Directory.GetAccessControl(path) : File.GetAccessControl(path);
        Require(acl.GetOwner(typeof(SecurityIdentifier)).Value == "S-1-5-32-544", "Not administrator-owned");
        bool system = false, admin = false;
        foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier)))
        {
            Require(rule.AccessControlType == AccessControlType.Allow, "Unexpected ACL deny");
            Require(rule.IdentityReference.Value == "S-1-5-18" || rule.IdentityReference.Value == "S-1-5-32-544", "Non-administrator can access journal");
            Require(rule.FileSystemRights == FileSystemRights.FullControl, "Incomplete installer access");
            system |= rule.IdentityReference.Value == "S-1-5-18"; admin |= rule.IdentityReference.Value == "S-1-5-32-544";
        }
        Require(system && admin, "Missing state access rule");
    }

    private static string Hash(string path)
    {
        using (var algorithm = SHA256.Create())
        using (var file = File.OpenRead(path)) return BitConverter.ToString(algorithm.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
    }

    private static void RealTransactionFixture(Assembly setup, Type native, object store)
    {
        // Real Windows file/registry/shortcut operations, but deliberately tiny
        // fixture bytes. This is not a full product/EXE installation acceptance.
        string target = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "AiMoOutput");
        Require(!Directory.Exists(target), "Sandbox already contains a product; refuse fixture installation");
        string temp = Path.Combine(Path.GetTempPath(), "AiMo-journal-fixture-" + Guid.NewGuid().ToString("N"));
        string source = Path.Combine(temp, "payload"); Directory.CreateDirectory(source);
        string launcher = Path.Combine(source, "AiMo.Launcher.exe");
        string nested = Path.Combine(source, "lib", "nested", "check.txt");
        Directory.CreateDirectory(Path.GetDirectoryName(nested));
        string uninstaller = Path.Combine(temp, "fixture-uninstaller.exe"); File.WriteAllText(uninstaller, "fixture-only-not-executable");
        Type transaction = setup.GetType("AiMo.Setup.Transaction", true);
        using (var mutex = new Mutex(false, @"Global\AiMoOutput.Installation"))
        {
            Require(mutex.WaitOne(0), "Another installer owns the fixture environment");
            try
            {
                for (int version = 1; version <= 2; version++)
                {
                    Invoke(native, null, "RequireNoInterruptedTransaction");
                    if (version == 2)
                    {
                        SetLegacyOwners(target);
                        string sid = WindowsIdentity.GetCurrent().User.Value;
                        try { Invoke(setup.GetType("AiMo.Setup.Files", true), null, "AuditInstalled", target); }
                        catch (TargetInvocationException error)
                        {
                            Require(error.InnerException is IOException && error.InnerException.Message.Contains(target) && error.InnerException.Message.Contains(sid),
                                "Strict audit did not identify the legacy-owner path and SID");
                            Console.WriteLine("native-legacy-owner-diagnostic passed");
                            goto strictRejected;
                        }
                        throw new Exception("Strict final-tree audit accepted a legacy owner");
                    strictRejected:;
                    }
                    File.WriteAllText(launcher, "fixture-program-" + version);
                    File.WriteAllText(nested, "fixture-nested-" + version);
                    File.WriteAllText(Path.Combine(source, "SHA256SUMS"), Hash(launcher) + "  AiMo.Launcher.exe\n" + Hash(nested) + "  lib/nested/check.txt\n");
                    Invoke(transaction, null, "Install", source, target, uninstaller, "2026.9.14." + version);
                    Require(File.ReadAllText(Path.Combine(target, "AiMo.Launcher.exe")) == "fixture-program-" + version, "Wrong installed fixture version");
                    Invoke(setup.GetType("AiMo.Setup.Files", true), null, "AuditInstalled", target);
                    object selected = null;
                    foreach (object r in (System.Collections.IEnumerable)Invoke(store.GetType(), store, "ReadAll"))
                        if ((string)Get(r, "Version") == "2026.9.14." + version) selected = r;
                    Require(selected != null, "No persisted transaction for installed fixture");
                    Require((string)Get(selected, "Stage") == "done", "Committed fixture cleanup did not finish");
                    bool registry = false, shortcut = false;
                    foreach (object step in (System.Collections.IEnumerable)Get(selected, "Steps"))
                    {
                        Require((bool)Get(step, "Completed"), "Committed an incomplete operation");
                        registry |= (string)Get(step, "Kind") == "registry"; shortcut |= (string)Get(step, "Kind") == "shortcut";
                    }
                    Require(registry, "Missing persisted registry operations");
                    Require((bool)Get(selected, "PublicShortcutSkipped") && !shortcut, "Unsafe public shortcut was not explicitly skipped");
                    Require(!Directory.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms), "AiMo")), "Skipped shortcut still created a directory");
                    if (version == 2)
                    {
                        string backup = (string)Get(selected, "Backup");
                        Require(!Directory.Exists(backup), "Automatic cleanup retained the old tree");
                        Require(Get(selected, "CleanupEntries") != null, "Cleanup has no persisted original inventory");
                        Console.WriteLine("native-automatic-old-tree-cleanup passed");
                    }
                    else
                    {
                        // Separate TEST-ONLY copy used to construct later interrupted
                        // recovery fixtures. The installer itself retains no backup.
                        recoverySeed = Path.Combine(Path.GetTempPath(), "AiMo-recovery-seed-" + Guid.NewGuid().ToString("N"));
                        CopyFixtureTree(setup, target, recoverySeed);
                    }
                    Console.WriteLine("native-install-transaction-v" + version + " passed");
                }
            }
            finally { mutex.ReleaseMutex(); }
        }
        // Guest-wide fixture state is discarded when this owned Sandbox closes.
        Directory.Delete(temp, true);
    }

    private static void SetLegacyOwners(string root)
    {
        var owner = WindowsIdentity.GetCurrent().User;
        foreach (string path in new[] { root }.Concat(Directory.GetDirectories(root, "*", SearchOption.AllDirectories)).Concat(Directory.GetFiles(root, "*", SearchOption.AllDirectories)))
        {
            if (Directory.Exists(path))
            {
                DirectorySecurity acl = Directory.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner);
                acl.SetOwner(owner); Directory.SetAccessControl(path, acl);
            }
            else
            {
                FileSecurity acl = File.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner);
                acl.SetOwner(owner); File.SetAccessControl(path, acl);
            }
        }
    }

    public static int Main(string[] args)
    {
        string ownPath = Assembly.GetExecutingAssembly().Location;
        if (Environment.UserName != "WDAGUtilityAccount" || !ownPath.StartsWith(@"C:\AiMoInput\helper\", StringComparison.OrdinalIgnoreCase)) return 20;
        try
        {
            var setup = Assembly.LoadFrom(Path.Combine(Path.GetDirectoryName(ownPath), "AiMo.Setup.exe"));
            var common = Assembly.LoadFrom(Path.Combine(Path.GetDirectoryName(ownPath), "AiMo.Common.dll"));
            var native = setup.GetType("AiMo.Setup.JournalStorage", true);
            object store = Invoke(native, null, "Open", true);
            if (args.Length == 2 && args[0] == "read")
            {
                object restored = Invoke(store.GetType(), store, "Read", args[1]);
                Require((string)Get(restored, "Id") == args[1] && (long)Get(restored, "Revision") == 1, "Separate process restored wrong state");
                ExpectBlocked(native); Console.WriteLine("separate-process-read-and-block passed"); return 0;
            }
            Require(args.Length == 0, "Unexpected probe arguments");
            Invoke(native, null, "RequireNoInterruptedTransaction");
            string id = Guid.NewGuid().ToString("N");
            var recordType = common.GetType("AiMo.Common.Installation.SetupJournalRecord", true);
            object record = Activator.CreateInstance(recordType, true);
            Set(record, "Id", id); Set(record, "Destination", Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "AiMoOutput"));
            Set(record, "Version", "2026.9.14.1"); Set(record, "ManifestHash", new string('a', 64)); Set(record, "CreatedUtc", DateTimeOffset.UtcNow.ToString("o"));
            var sessionType = common.GetType("AiMo.Common.Installation.SetupJournalSession", true);
            object session = Activator.CreateInstance(sessionType, All, null, new object[] { store, record }, null);
            string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "AiMo", "Installer", "transactions");
            string file = Path.Combine(root, id + ".json");
            CheckAcl(root); CheckAcl(file); Console.WriteLine("native-directory-and-file-acl passed");
            byte[] original = File.ReadAllBytes(file);
            ExpectBlocked(native); Console.WriteLine("pending-blocks-new-setup passed");
            using (var child = Process.Start(new ProcessStartInfo(ownPath, "read " + id) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true }))
            {
                if (!child.WaitForExit(20000)) { child.Kill(); throw new Exception("Read-only child timed out"); }
                Console.Write(child.StandardOutput.ReadToEnd()); Console.Write(child.StandardError.ReadToEnd());
                Require(child.ExitCode == 0, "Separate process could not restore journal");
            }
            File.WriteAllText(file, "corrupted-record");
            ExpectBlocked(native); Console.WriteLine("corruption-blocks-new-setup passed");
            File.WriteAllBytes(file, original);
            Invoke(sessionType, session, "Save", "rolling-back", null);
            Invoke(sessionType, session, "Save", "rolled-back", null);
            Invoke(native, null, "RequireNoInterruptedTransaction");
            object final = Invoke(store.GetType(), store, "Read", id);
            Require((long)Get(final, "Revision") == 3 && (string)Get(final, "Stage") == "rolled-back", "Atomic replacement did not persist the final revision");
            CheckAcl(file); Console.WriteLine("atomic-replace-and-terminal-state passed");
            File.Delete(file); Console.WriteLine("owned-fixture-cleanup passed");
            RealTransactionFixture(setup, native, store);
            CleanupFixture(setup, store);
            string foreignShortcut = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms), "AiMo", "AiMo.lnk");
            Directory.CreateDirectory(Path.GetDirectoryName(foreignShortcut));
            File.WriteAllText(foreignShortcut, "external-fixture-shortcut");
            using (var mutex = new Mutex(false, @"Global\AiMoOutput.Installation"))
            {
                Require(mutex.WaitOne(0), "Another installer owns fixture");
                try { Require(Invoke(setup.GetType("AiMo.Setup.Recovery", true), null, "OwnedShortcutRemoval", Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "AiMoOutput"), "2026.9.14.2") == null, "Skipped shortcut acquired removal ownership"); }
                finally { mutex.ReleaseMutex(); }
            }
            Require(File.ReadAllText(foreignShortcut) == "external-fixture-shortcut", "Uninstall touched a skipped shortcut");
            RecoveryFixture(setup, store);
            Require(File.ReadAllText(foreignShortcut) == "external-fixture-shortcut", "Recovery touched a skipped shortcut");
            Console.WriteLine("native-skipped-shortcut-preserved-by-uninstall-and-recovery passed");
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error); PrintShortcutAcl(); return 1; }
    }

    private static void PrintShortcutAcl()
    {
        string root = Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms);
        foreach (string path in new[] { root, Path.Combine(root, "AiMo"), Path.Combine(root, "AiMo", "AiMo.lnk") })
        {
            if (!Directory.Exists(path) && !File.Exists(path)) continue;
            FileSystemSecurity acl = Directory.Exists(path) ? (FileSystemSecurity)Directory.GetAccessControl(path) : File.GetAccessControl(path);
            Console.WriteLine("ACL path=" + path + " owner=" + acl.GetOwner(typeof(SecurityIdentifier)).Value);
            foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier)))
                Console.WriteLine("ACE sid=" + rule.IdentityReference.Value + " type=" + rule.AccessControlType + " rights=" + rule.FileSystemRights +
                    " inheritance=" + rule.InheritanceFlags + " propagation=" + rule.PropagationFlags + " inherited=" + rule.IsInherited);
        }
    }

    private static int RecoverChild(Assembly setup, string id)
    { return SetupChild(setup, "recover", id); }

    private static int SetupChild(Assembly setup, string operation, string id)
    {
        using (var child = Process.Start(new ProcessStartInfo(setup.Location, operation + " " + id)
        { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true }))
        {
            if (!child.WaitForExit(30000)) { child.Kill(); throw new Exception("Owned recovery child timed out"); }
            Console.Write(child.StandardOutput.ReadToEnd()); Console.Write(child.StandardError.ReadToEnd());
            return child.ExitCode;
        }
    }

    private static void RecoveryFixture(Assembly setup, object store)
    {
        object record = null;
        foreach (object candidate in (System.Collections.IEnumerable)Invoke(store.GetType(), store, "ReadAll"))
            if ((string)Get(candidate, "Version") == "2026.9.14.2") record = candidate;
        Require(record != null, "Missing owned upgrade fixture");
        string id = (string)Get(record, "Id"), target = (string)Get(record, "Destination");
        Require(RecoverChild(setup, id) != 0, "Committed fixture was rolled back");
        Console.WriteLine("native-committed-recovery-refused passed");
        // Test-only crash-state construction from the actual transaction's exact
        // before/after snapshots. This is not a process-kill or power-loss test.
        long revision = (long)Get(record, "Revision");
        CopyFixtureTree(setup, recoverySeed, (string)Get(record, "Backup"));
        Set(record, "CleanupEntries", null);
        Set(record, "Stage", "registering"); Set(record, "Revision", revision + 1);
        Invoke(store.GetType(), store, "Write", record, revision);
        using (var machine = Microsoft.Win32.RegistryKey.OpenBaseKey(Microsoft.Win32.RegistryHive.LocalMachine, Microsoft.Win32.RegistryView.Registry64))
        using (var key = machine.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\AiMoOutput", true))
        {
            key.SetValue("DisplayVersion", "external-fixture-change"); key.Flush();
            Require(RecoverChild(setup, id) != 0, "External registry modification was overwritten");
            Require((string)key.GetValue("DisplayVersion") == "external-fixture-change", "Lost conflict evidence");
            Require(File.ReadAllText(Path.Combine(target, "AiMo.Launcher.exe")) == "fixture-program-2", "Conflict still moved program files");
            key.SetValue("DisplayVersion", "2026.9.14.2"); key.Flush();
        }
        Console.WriteLine("native-recovery-conflict-preserves-files passed");
        Require(RecoverChild(setup, id) == 0, "Separate-process recovery failed");
        Require(File.ReadAllText(Path.Combine(target, "AiMo.Launcher.exe")) == "fixture-program-1", "Old program was not restored");
        object restored = Invoke(store.GetType(), store, "Read", id);
        Require((string)Get(restored, "Stage") == "rolled-back", "Recovery terminal state missing");
        Require(File.ReadAllText(Path.Combine((string)Get(restored, "Failed"), "AiMo.Launcher.exe")) == "fixture-program-2", "New recovery evidence lost");
        Require(RecoverChild(setup, id) == 0, "Repeated recovery was not idempotent");
        Console.WriteLine("native-cross-process-and-repeat-recovery passed");
    }

    private static void CopyFixtureTree(Assembly setup, string source, string target)
    {
        Require(!Directory.Exists(target), "Test reconstruction target already exists");
        Directory.CreateDirectory(target);
        foreach (string directory in Directory.GetDirectories(source, "*", SearchOption.AllDirectories))
            Directory.CreateDirectory(Path.Combine(target, directory.Substring(source.Length + 1)));
        foreach (string file in Directory.GetFiles(source, "*", SearchOption.AllDirectories))
            File.Copy(file, Path.Combine(target, file.Substring(source.Length + 1)));
        Invoke(setup.GetType("AiMo.Setup.Files", true), null, "ProtectAndUnblock", target);
    }

    private static void CleanupFixture(Assembly setup, object store)
    {
        object record = null;
        foreach (object candidate in (System.Collections.IEnumerable)Invoke(store.GetType(), store, "ReadAll"))
            if ((string)Get(candidate, "Version") == "2026.9.14.2") record = candidate;
        string id = (string)Get(record, "Id"), backup = (string)Get(record, "Backup"), target = (string)Get(record, "Destination");
        CopyFixtureTree(setup, recoverySeed, backup);
        long revision = (long)Get(record, "Revision"); Set(record, "Stage", "cleanup-pending"); Set(record, "Revision", revision + 1);
        Invoke(store.GetType(), store, "Write", record, revision);
        string lockedFile = Path.Combine(backup, "AiMo.Launcher.exe");
        using (var locked = new FileStream(lockedFile, FileMode.Open, FileAccess.Read, FileShare.Read))
            Require(SetupChild(setup, "cleanup", id) != 0, "Cleanup ignored the held file");
        Require(File.Exists(lockedFile), "Failed cleanup lost recovery bytes");
        // Simulate one completed deletion followed by interruption, then a new
        // unrelated file. No process termination or power-loss claim is made.
        File.Delete(Path.Combine(backup, "Uninstall.exe"));
        string foreign = Path.Combine(backup, "external.txt"); File.WriteAllText(foreign, "foreign-fixture");
        Require(SetupChild(setup, "cleanup", id) != 0, "Cleanup accepted an unknown file");
        Require(SetupChild(setup, "preflight", "") == 11, "Next installation ignored unresolved cleanup");
        Require(File.ReadAllText(foreign) == "foreign-fixture" && File.Exists(lockedFile), "Conflict still deleted files");
        Require(File.ReadAllText(Path.Combine(target, "AiMo.Launcher.exe")) == "fixture-program-2", "Cleanup changed active version");
        File.Delete(foreign); // only the exact file created by this fixture
        Require(SetupChild(setup, "cleanup", id) == 0 && !Directory.Exists(backup), "Partial cleanup could not resume");
        Require(SetupChild(setup, "cleanup", id) == 0, "Terminal cleanup was not idempotent");
        Require((string)Get(Invoke(store.GetType(), store, "Read", id), "Stage") == "done", "Cleanup did not persist completion");
        Console.WriteLine("native-cleanup-lock-conflict-partial-retry passed");
    }
}
