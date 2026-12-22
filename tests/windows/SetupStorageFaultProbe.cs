// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// net48-only Sandbox fixture. No physical disk selection, no host paths.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Linq;
using Microsoft.Win32;

internal static class SetupStorageFaultProbe
{
    private const BindingFlags All = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.Instance;
    private static object Call(Type type, object target, string name, params object[] args) { return type.GetMethod(name, All).Invoke(target, args); }
    private static object Get(object target, string name) { return target.GetType().GetProperty(name, All).GetValue(target, null); }
    private static void Require(bool value, string message) { if (!value) throw new Exception(message); }
    private static string Hash(string file) { using (var h = SHA256.Create()) using (var f = File.OpenRead(file)) return BitConverter.ToString(h.ComputeHash(f)).Replace("-", "").ToLowerInvariant(); }
    private static void Install(Assembly setup, string source, string target, string uninstaller, string version)
    {
        using (var mutex = new Mutex(false, @"Global\AiMoOutput.Installation"))
        {
            bool owned; try { owned = mutex.WaitOne(0); } catch (AbandonedMutexException) { owned = true; }
            Require(owned, "Another installer owns fixture");
            try { Call(setup.GetType("AiMo.Setup.Transaction", true), null, "Install", source, target, uninstaller, version); }
            finally { mutex.ReleaseMutex(); }
        }
    }
    private static string Payload(string root, string name, bool large)
    {
        string source = Path.Combine(root, name); Directory.CreateDirectory(source);
        string launcher = Path.Combine(source, "AiMo.Launcher.exe"); File.WriteAllText(launcher, name);
        string manifest = Hash(launcher) + "  AiMo.Launcher.exe\n";
        if (large)
        {
            string file = Path.Combine(source, "large.bin");
            using (var output = File.Create(file)) { byte[] block = new byte[1024 * 1024]; for (int i = 0; i < 32; i++) output.Write(block, 0, block.Length); }
            manifest += Hash(file) + "  large.bin\n";
        }
        File.WriteAllText(Path.Combine(source, "SHA256SUMS"), manifest); return source;
    }
    private static string VersionValue()
    { using (var key = Registry.LocalMachine.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\AiMoOutput")) return key == null ? null : (string)key.GetValue("DisplayVersion"); }
    private static string TreeHash(Assembly setup, string root) { return (string)Call(setup.GetType("AiMo.Setup.Files", true), null, "TreeDigest", root); }
    private static string AccessIdentity(DirectorySecurity acl)
    {
        return acl.GetOwner(typeof(SecurityIdentifier)).Value + "|protected=" + acl.AreAccessRulesProtected + "|" +
            string.Join(";", acl.GetAccessRules(true, true, typeof(SecurityIdentifier)).Cast<FileSystemAccessRule>()
                .Select(r => r.IdentityReference.Value + ":" + r.AccessControlType + ":" + (int)r.FileSystemRights + ":" + r.InheritanceFlags + ":" + r.PropagationFlags + ":" + r.IsInherited)
                .OrderBy(r => r, StringComparer.Ordinal));
    }

    private static void PermissionFailure(Assembly setup, string root, string source, string next, string uninstaller)
    {
        string target = Path.Combine(root, "permission", "AiMoOutput"); Directory.CreateDirectory(Path.GetDirectoryName(target));
        Install(setup, source, target, uninstaller, "2026.9.15.1");
        string before = TreeHash(setup, target), version = VersionValue();
        string journals = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "AiMo", "Installer", "transactions");
        int count = Directory.GetFiles(journals, "*.json").Length;
        var original = Directory.GetAccessControl(journals); byte[] descriptor = original.GetSecurityDescriptorBinaryForm();
        string oldSddl = original.GetSecurityDescriptorSddlForm(AccessControlSections.Access | AccessControlSections.Owner);
        string originalAccess = AccessIdentity(original);
        var restricted = Directory.GetAccessControl(journals);
        using (var identity = WindowsIdentity.GetCurrent()) restricted.AddAccessRule(new FileSystemAccessRule(identity.User, FileSystemRights.CreateFiles, AccessControlType.Deny));
        bool denied = false;
        try
        {
            Directory.SetAccessControl(journals, restricted);
            try { Install(setup, next, target, uninstaller, "2026.9.15.2"); }
            catch (TargetInvocationException error) { denied = error.InnerException is UnauthorizedAccessException; if (!denied) throw; }
        }
        finally { var restore = new DirectorySecurity(); restore.SetSecurityDescriptorBinaryForm(descriptor); Directory.SetAccessControl(journals, restore); }
        Require(denied, "Journal write denial was not observed");
        var restored = Directory.GetAccessControl(journals);
        Console.WriteLine("fixture-acl-before=" + oldSddl);
        Console.WriteLine("fixture-acl-after=" + restored.GetSecurityDescriptorSddlForm(AccessControlSections.Access | AccessControlSections.Owner));
        Require(AccessIdentity(restored) == originalAccess, "Fixture journal access rules or owner were not restored");
        Require(TreeHash(setup, target) == before && VersionValue() == version, "Write-denied install replaced program or registry");
        Require(Directory.GetFiles(journals, "*.json").Length == count, "Write-denied install published a transaction");
        Console.WriteLine("native-journal-write-denial-before-mutation passed");
    }

    private static void Diskpart(string root, string script, string name)
    {
        string file = Path.Combine(root, name + ".txt"); File.WriteAllText(file, script, Encoding.ASCII);
        var start = new ProcessStartInfo(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "diskpart.exe"), "/s \"" + file + "\"")
        { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
        using (var child = Process.Start(start))
        {
            var output = new StringBuilder(); DataReceivedEventHandler collect = (_, e) => { if (e.Data != null) lock (output) output.AppendLine(e.Data); };
            child.OutputDataReceived += collect; child.ErrorDataReceived += collect; child.BeginOutputReadLine(); child.BeginErrorReadLine();
            if (!child.WaitForExit(60000)) { child.Kill(); child.WaitForExit(); throw new Exception("Owned virtual-disk command timed out"); }
            child.WaitForExit(); Console.WriteLine(output.ToString());
            Require(child.ExitCode == 0, "Virtual disk command failed");
        }
    }

    private static void DiskFull(Assembly setup, string root, string source, string next, string uninstaller)
    {
        Require(!Directory.Exists(@"V:\"), "V drive is already in use; refuse disk fixture");
        string disk = Path.Combine(root, "fixture.vhdx"), label = "AiMoFault" + Guid.NewGuid().ToString("N").Substring(0, 8);
        Require(!File.Exists(disk), "Virtual disk already exists");
        Diskpart(root, "create vdisk file=\"" + disk + "\" maximum=64 type=expandable\r\nselect vdisk file=\"" + disk + "\"\r\nattach vdisk\r\ncreate partition primary\r\nformat fs=ntfs quick label=\"" + label + "\"\r\nassign letter=V\r\nexit\r\n", "create-owned-vdisk");
        var elapsed = Stopwatch.StartNew();
        try
        {
            var drive = new DriveInfo("V");
            Require(drive.IsReady && drive.VolumeLabel == label && drive.DriveFormat == "NTFS" && drive.TotalSize <= 70L * 1024 * 1024, "Virtual drive identity mismatch");
            string target = @"V:\AiMoOutput"; Install(setup, source, target, uninstaller, "2026.9.15.1");
            string before = TreeHash(setup, target), version = VersionValue(), fill = @"V:\fixture-fill.bin";
            Require(!File.Exists(fill), "Fill file already exists"); bool full = false;
            try { using (var output = File.Create(fill)) { byte[] block = new byte[1024 * 1024]; for (int i = 0; i < 128; i++) output.Write(block, 0, block.Length); output.Flush(true); } }
            catch (IOException error) { full = (error.HResult & 0xffff) == 112 || (error.HResult & 0xffff) == 39; if (!full) throw; }
            Require(full, "Virtual disk did not reach disk-full");
            bool rejected = false;
            try { Install(setup, next, target, uninstaller, "2026.9.15.2"); }
            catch (TargetInvocationException error)
            {
                var io = error.InnerException as IOException;
                rejected = io != null && ((io.HResult & 0xffff) == 112 || (io.HResult & 0xffff) == 39);
                if (!rejected) throw;
            }
            Require(rejected && TreeHash(setup, target) == before && VersionValue() == version, "Disk-full install did not preserve the original");
            File.Delete(fill); // exact filler created above, not a recursive cleanup
            Call(setup.GetType("AiMo.Setup.JournalStorage", true), null, "RequireNoInterruptedTransaction");
            Console.WriteLine("native-real-disk-full-preserves-old-install passed");
        }
        finally
        {
            // Microsoft documents a 15-second interval between diskpart scripts.
            if (elapsed.ElapsedMilliseconds < 15000) Thread.Sleep((int)(15000 - elapsed.ElapsedMilliseconds));
            Diskpart(root, "select vdisk file=\"" + disk + "\"\r\ndetach vdisk\r\nexit\r\n", "detach-owned-vdisk");
        }
    }

    public static int Main()
    {
        if (Environment.UserName != "WDAGUtilityAccount" || !Assembly.GetExecutingAssembly().Location.StartsWith(@"C:\AiMoInput\helper\", StringComparison.OrdinalIgnoreCase)) return 20;
        try
        {
            var setup = Assembly.LoadFrom(@"C:\AiMoInput\helper\AiMo.Setup.exe");
            string root = @"C:\AiMoStorageFaults-" + Guid.NewGuid().ToString("N"); Directory.CreateDirectory(root);
            string source = Payload(root, "small", false), next = Payload(root, "large", true), uninstaller = Path.Combine(root, "fixture-uninstaller.exe");
            File.WriteAllText(uninstaller, "fixture-only");
            PermissionFailure(setup, root, source, next, uninstaller);
            DiskFull(setup, root, source, next, uninstaller);
            Console.WriteLine("native-storage-fault-matrix passed"); return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }
}
