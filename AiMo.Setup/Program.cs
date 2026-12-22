// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using AiMo.Common.Installation;
using Microsoft.Win32;
using Newtonsoft.Json;

namespace AiMo.Setup
{
    internal sealed class SetupFailure : Exception
    {
        internal readonly int ExitCode;
        internal SetupFailure(int code, string message) : base(message) { ExitCode = code; }
    }

    internal sealed class RuntimePin
    {
        public string version = "", url = "", algorithm = "", hash = "";
        public long size = 0;
    }

    internal static class Program
    {
        internal static readonly string Home = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location)!;
        [STAThread]
        private static int Main(string[] args)
        {
            try
            {
                SetupInstallOptions? install = null;
                if (args.FirstOrDefault() == "install")
                {
                    try { install = SetupInstallOptions.Parse(args); }
                    catch (ArgumentException error) { throw new SetupFailure(10, error.Message); }
                    args = install.Arguments;
                    if (install.Output != null)
                    {
                        // The installer UI polls progress instead of blocking on a pipe; it replays this UTF-16LE transcript afterwards.
                        var output = TextWriter.Synchronized(new BestEffortWriter(new StreamWriter(new FileStream(Files.CheckPath(install.Output),
                            FileMode.Create, FileAccess.Write, FileShare.Read), new UnicodeEncoding(false, false)) { AutoFlush = true }));
                        Console.SetOut(output); Console.SetError(output);
                    }
                    if (install.Progress != null) SetupProgress.Start(Files.CheckPath(install.Progress));
                    if (install.AllowedDrives != null && SetupInstallOptions.NormalizeDrives(install.AllowedDrives) == null)
                        throw new SetupFailure(10, "Invalid allowed drives: " + install.AllowedDrives);
                }
                if (Environment.OSVersion.Platform != PlatformID.Win32NT || !Environment.Is64BitProcess)
                    throw new SetupFailure(10, "A 64-bit Windows process is required.");
                if (args.Length == 1 && args[0] == "probe")
                {
                    bool present = DesktopPresent();
                    Console.WriteLine(present ? "desktop-runtime-present" : "desktop-runtime-missing");
                    return present ? 0 : 3;
                }
                RequireAdministrator();
                if (args.Length == 2 && args[0] == "verify-microsoft")
                {
                    Files.CheckPath(args[1]);
                    using (var locked = File.Open(args[1], FileMode.Open, FileAccess.Read, FileShare.Read))
                    {
                        if (!Files.Matches(args[1], Pins()["dotnet"])) throw new SetupFailure(9, "Microsoft prerequisite bytes differ from the embedded pin.");
                        Authenticode.VerifyMicrosoft(args[1], locked);
                    }
                    return 0;
                }
                using (var mutex = new Mutex(false, @"Global\AiMoOutput.Installation"))
                {
                    bool owned;
                    try { owned = mutex.WaitOne(0); }
                    catch (AbandonedMutexException) { owned = true; Console.Error.WriteLine("Previous installer interrupted; persistent state must be checked before mutation."); }
                    if (!owned) throw new SetupFailure(2, "Another product installer is active.");
                    try
                    {
                        if (args.Length == 1 && args[0] == "pending") { JournalStorage.PrintStatus(); return 0; }
                        if (args.Length == 2 && args[0] == "recover") { Recovery.Run(args[1]); return 0; }
                        // Managed (MSI) deployments run inside another Windows Installer transaction and must not start the
                        // Microsoft runtime installer (its MSIs would wait on the same execution mutex): they only check it.
                        bool preflight = args.FirstOrDefault() == "preflight" && (args.Length == 1 || (args.Length == 2 && args[1] == "--require-prerequisites"));
                        if (preflight || (args.Length == 2 && args[0] == "uninstall")) Recovery.Pending();
                        // A normal mutex acquisition after a process crash does not
                        // prove that the preceding filesystem/registry transaction ended.
                        if (args.FirstOrDefault() != "audit") JournalStorage.RequireNoInterruptedTransaction();
                        if (preflight) Cleanup.Pending();
                        switch (args.FirstOrDefault())
                        {
                            case "preflight" when preflight: CheckBusy(180); return args.Length == 1 ? EnsureDesktop() : RequireDesktop();
                            case "check" when args.Length == 1: CheckBusy(0); return 0;
                            case "cleanup" when args.Length == 2: Cleanup.Run(args[1]); return 0;
                            case "uninstall" when args.Length == 2: CheckBusy(0); Cleanup.Pending(); UninstallTransaction.Run(args[1]); UserShortcuts.Remove(args[1]); return 0;
                            case "user-shortcuts" when args.Length == 2: return UserShortcuts.Publish(args[1]);
                            case "node" when args.Length == 3: PrepareNode(args[1], args[2]); return 0;
                            case "audit" when args.Length == 2: Files.AuditInstalled(args[1]); return 0;
                            case "install" when args.Length == 5: CheckBusy(0); Cleanup.Pending(); if (!DesktopPresent()) return 3; return Transaction.Install(args[1], args[2], args[3], args[4], install!.AllowedDrives == null ? null : SetupInstallOptions.NormalizeDrives(install.AllowedDrives)) ? 20 : 0;
                            default: throw new SetupFailure(10, "Unsupported setup operation or arguments.");
                        }
                    }
                    finally { mutex.ReleaseMutex(); }
                }
            }
            catch (SetupFailure error) { Console.Error.WriteLine("setup_failed: " + error.Message); return error.ExitCode; }
            catch (Exception error) { Console.Error.WriteLine("setup_failed: " + error.GetType().Name + ": " + error.Message); Console.Error.WriteLine(error.StackTrace); return 1; }
        }

        private static void RequireAdministrator()
        {
            using (var id = WindowsIdentity.GetCurrent())
                if (!new WindowsPrincipal(id).IsInRole(WindowsBuiltInRole.Administrator))
                    throw new SetupFailure(10, "Run AiMo Setup through its administrator installation entry.");
        }

        internal static Dictionary<string, RuntimePin> Pins()
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("AiMo.Setup.RuntimePins.json"))
            using (var reader = new StreamReader(stream!))
                return JsonConvert.DeserializeObject<Dictionary<string, RuntimePin>>(reader.ReadToEnd(),
                    new JsonSerializerSettings { MissingMemberHandling = MissingMemberHandling.Error })!;
        }

        internal static void CheckBusy(int seconds)
        {
            var timer = Stopwatch.StartNew();
            while (true)
            {
                // Query failures are errors, not proof that the machine is idle.
                using (var query = new ManagementObjectSearcher("SELECT Name,CommandLine FROM Win32_Process"))
                {
                    query.Options.Timeout = TimeSpan.FromSeconds(10);
                    using (var rows = query.Get())
                    {
                        bool busy = false;
                        foreach (ManagementObject row in rows)
                        using (row)
                        {
                            string name = Convert.ToString(row["Name"]) ?? "";
                            if (new[] { "Rhino.exe", "AiMo.Launcher.exe", "AiMo.Router.exe", "AiMo.Editor.exe", "windowsdesktop-runtime.exe" }.Contains(name, StringComparer.OrdinalIgnoreCase) ||
                                (name.Equals("node.exe", StringComparison.OrdinalIgnoreCase) &&
                                 (row["CommandLine"] == null || Convert.ToString(row["CommandLine"])!.IndexOf("connector", StringComparison.OrdinalIgnoreCase) >= 0))) busy = true;
                        }
                        if (!busy) return;
                    }
                }
                if (timer.Elapsed.TotalSeconds >= seconds) throw new SetupFailure(2, "Close AiMo and Rhino; a product or prerequisite process is still active.");
                Thread.Sleep(500);
            }
        }

        internal static bool DesktopPresent()
        {
            string dotnet = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "dotnet", "dotnet.exe");
            if (!File.Exists(dotnet)) return false;
            var run = Run(dotnet, "--list-runtimes", 15000, true);
            if (run.Code != 0) throw new SetupFailure(4, "Native x64 dotnet runtime inspection failed.");
            return SetupPolicy.HasDesktopRuntime(run.Output);
        }

        private static int RequireDesktop()
        {
            if (DesktopPresent()) { Console.WriteLine("x64 Desktop Runtime present."); return 0; }
            throw new SetupFailure(12, "Microsoft .NET 8 Desktop Runtime (x64) is required. Deploy it before AiMo (managed installs do not install prerequisites).");
        }

        private static int EnsureDesktop()
        {
            if (DesktopPresent()) { Console.WriteLine("x64 Desktop Runtime present; download/install skipped."); return 0; }
            string scratch = Files.NewScratch();
            bool retain = false;
            try
            {
                string installer = Path.Combine(scratch, "windowsdesktop-runtime.exe");
                Download(Pins()["dotnet"], installer);
                // Signature verification is a bounded child operation, unlike installation.
                var signature = Run(Assembly.GetExecutingAssembly().Location, "verify-microsoft " + Quote(installer), 120000, true);
                if (signature.Code != 0) throw new SetupFailure(9, "Microsoft signature verification failed or timed out. " + signature.Output);
                string log = Path.Combine(Path.GetTempPath(), "AiMo-dotnet-" + Guid.NewGuid().ToString("N") + ".log");
                Console.WriteLine("Installing official Microsoft Desktop Runtime. Log: " + log);
                using (var locked = File.Open(installer, FileMode.Open, FileAccess.Read, FileShare.Read))
                using (var process = Process.Start(new ProcessStartInfo(installer, "/install /quiet /norestart /log " + Quote(log)) { UseShellExecute = false, CreateNoWindow = true })!)
                {
                    var handle = process.Handle;
                    if (!process.WaitForExit(600000))
                    {
                        retain = true;
                        Console.Error.WriteLine("Prerequisite still running; do not retry. PID=" + process.Id + "; retained=" + scratch);
                        return SetupPolicy.AfterInstall(false, null, false);
                    }
                    int vendor = process.ExitCode;
                    bool verified = false;
                    if (vendor == 0)
                        try { verified = DesktopPresent(); }
                        catch (Exception error) { Console.Error.WriteLine("Runtime recheck failed: " + error.Message); }
                    int result = SetupPolicy.AfterInstall(true, vendor, verified);
                    Console.WriteLine("Prerequisite vendor exit=" + vendor + "; setup exit=" + result + "; log=" + log);
                    return result;
                }
            }
            finally { if (!retain) Files.Cleanup(scratch); }
        }

        private static void PrepareNode(string payload, string existing)
        {
            payload = Files.CheckPath(payload); existing = Files.CheckPath(existing);
            var pin = Pins()["node"];
            string target = Path.Combine(payload, "lib", "connector", "runtime", "node.exe");
            Files.CheckPath(target);
            string scratch = Files.NewScratch();
            try
            {
                string node = Path.Combine(scratch, "node.exe");
                string previous = Files.CheckPath(Path.Combine(existing, "lib", "connector", "runtime", "node.exe"));
                if (Files.Matches(previous, pin)) { File.Copy(previous, node); Console.WriteLine("Reusing verified product Node; download skipped."); }
                else Download(pin, node);
                if (!Files.Matches(node, pin)) throw new SetupFailure(9, "Staged Node bytes do not match the fixed version.");
                File.Copy(node, target, true);
                if (!Files.Matches(target, pin)) throw new SetupFailure(9, "Payload Node verification failed.");
            }
            finally { Files.Cleanup(scratch); }
        }

        private static void Download(RuntimePin pin, string target)
        {
            var uri = new Uri(pin.url);
            if (uri.Scheme != "https" || !uri.IsDefaultPort || uri.UserInfo.Length != 0 || uri.Query.Length != 0 || uri.Fragment.Length != 0 ||
                !new[] { "nodejs.org", "builds.dotnet.microsoft.com" }.Contains(uri.Host, StringComparer.Ordinal))
                throw new SetupFailure(9, "Embedded runtime URL is invalid.");
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            for (int attempt = 1; attempt <= 3; attempt++)
            {
                try
                {
                    Console.WriteLine("Downloading " + uri.Host + " " + pin.version + ", attempt " + attempt + "/3.");
                    using (var handler = new HttpClientHandler { AllowAutoRedirect = false })
                    using (var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(180), MaxResponseContentBufferSize = pin.size })
                    using (var response = client.GetAsync(uri).GetAwaiter().GetResult())
                    {
                        if (response.StatusCode != HttpStatusCode.OK) throw new IOException("HTTP " + (int)response.StatusCode);
                        byte[] bytes = response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult();
                        if (bytes.LongLength != pin.size) throw new IOException("Wrong download length.");
                        File.WriteAllBytes(target, bytes);
                    }
                    if (!Files.Matches(target, pin)) throw new IOException("Wrong download hash.");
                    Console.WriteLine("Runtime bytes verified."); return;
                }
                catch (Exception error)
                {
                    if (File.Exists(target)) File.Delete(target);
                    Console.Error.WriteLine("Download failed: " + error.Message);
                    if (attempt == 3) throw new SetupFailure(8, "Official runtime download failed after three attempts.");
                    Thread.Sleep(attempt * 2000);
                }
            }
        }

        internal static string Quote(string value) => SetupPolicy.QuoteArgument(value);

        private static (int? Code, string Output) Run(string executable, string arguments, int timeout, bool killOnTimeout)
        {
            var output = new StringBuilder();
            using (var p = new Process { StartInfo = new ProcessStartInfo(executable, arguments) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true } })
            {
                DataReceivedEventHandler collect = (_, e) => { if (e.Data != null) lock (output) { if (output.Length < 65536) output.AppendLine(e.Data.Substring(0, Math.Min(e.Data.Length, 65536 - output.Length))); } };
                p.OutputDataReceived += collect; p.ErrorDataReceived += collect;
                p.Start(); p.BeginOutputReadLine(); p.BeginErrorReadLine();
                if (!p.WaitForExit(timeout)) { if (killOnTimeout) { p.Kill(); p.WaitForExit(); } return (null, "Read-only inspection timed out."); }
                p.WaitForExit();
                lock (output) return (p.ExitCode, output.ToString());
            }
        }
    }

    internal static class Files
    {
        internal static string CheckPath(string path)
        {
            if (!Regex.IsMatch(path, @"^[A-Za-z]:[\\/]")) throw new IOException("A local fully qualified path is required.");
            string full = Path.GetFullPath(path);
            if (full != Path.GetPathRoot(full)) full = full.TrimEnd('\\');
            for (string? cursor = full; !string.IsNullOrEmpty(cursor); cursor = Path.GetDirectoryName(cursor))
                if ((File.Exists(cursor) || Directory.Exists(cursor)) && (File.GetAttributes(cursor) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("Redirected installation path rejected.");
            return full;
        }

        internal static string Digest(string path, string algorithm = "SHA256")
        {
            using (var hash = algorithm == "SHA512" ? (HashAlgorithm)SHA512.Create() : SHA256.Create())
            using (var file = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                SetupProgress.Tick();
                return BitConverter.ToString(hash.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
            }
        }

        internal static string TreeDigest(string root)
        {
            root = CheckPath(root);
            var lines = TreeFiles(root).Select(path => path.Substring(root.Length + 1).Replace('\\', '/') + "\0" + Digest(path))
                .OrderBy(line => line, StringComparer.Ordinal).ToArray();
            using (var hash = SHA256.Create())
                return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(string.Join("\n", lines)))).Replace("-", "").ToLowerInvariant();
        }

        internal static bool Matches(string path, RuntimePin pin) => File.Exists(path) &&
            (File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0 && new FileInfo(path).Length == pin.size && Digest(path, pin.algorithm) == pin.hash;

        internal static DirectorySecurity DirectoryAcl(bool users)
        {
            var acl = new DirectorySecurity(); acl.SetAccessRuleProtection(true, false);
            acl.SetOwner(new SecurityIdentifier("S-1-5-32-544"));
            foreach (string sid in users ? new[] { "S-1-5-18", "S-1-5-32-544", "S-1-5-32-545" } : new[] { "S-1-5-18", "S-1-5-32-544" })
                acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid), sid.EndsWith("-545", StringComparison.Ordinal) ? FileSystemRights.ReadAndExecute : FileSystemRights.FullControl,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            return acl;
        }

        internal static string NewScratch()
        {
            string path = CheckPath(Path.Combine(Path.GetTempPath(), "AiMo-runtime-" + Guid.NewGuid().ToString("N")));
            Directory.CreateDirectory(path, DirectoryAcl(false)); return path;
        }

        internal static void Cleanup(string path)
        {
            try { if (Directory.Exists(path)) { CheckPath(path); Directory.Delete(path, true); } }
            catch (Exception error) { Console.Error.WriteLine("Cleanup pending at " + path + ": " + error.Message); }
        }

        internal static Dictionary<string, string> ValidateTree(string root, bool installed = false)
        {
            root = CheckPath(root);
            var expected = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (string line in File.ReadAllLines(Path.Combine(root, "SHA256SUMS")))
            {
                var match = Regex.Match(line, "^([a-f0-9]{64})  (.+)$");
                if (!match.Success || !SetupPolicy.SafeRelativeName(match.Groups[2].Value)) throw new IOException("Invalid payload manifest path.");
                expected.Add(match.Groups[2].Value, match.Groups[1].Value);
            }
            int count = 0;
            foreach (string path in TreeFiles(root))
            {
                string name = path.Substring(root.Length + 1).Replace('\\', '/');
                if (name == "SHA256SUMS") continue;
                if (installed && new[] { "Uninstall.exe", "installed-release.txt", "update-public.pem" }.Contains(name, StringComparer.Ordinal)) continue;
                if (!expected.TryGetValue(name, out string? hash) || Digest(path) != hash) throw new IOException("Payload mismatch: " + name);
                count++;
            }
            if (count != expected.Count || count == 0) throw new IOException("Incomplete payload.");
            return expected;
        }

        internal static void AuditInstalled(string root)
        {
            root = CheckPath(root);
            var manifest = ValidateTree(root, true);
            var paths = new[] { root }.Concat(Directory.EnumerateDirectories(root, "*", SearchOption.AllDirectories)).Concat(TreeFiles(root)).ToArray();
            foreach (string path in paths)
            {
                SetupProgress.Tick();
                FileSystemSecurity acl = Directory.Exists(path) ? (FileSystemSecurity)Directory.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner)
                    : File.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner);
                string owner = acl.GetOwner(typeof(SecurityIdentifier)).Value;
                if (owner != "S-1-5-32-544")
                    throw new IOException("Unexpected installation owner at " + path + ": " + owner);
                bool readable = false;
                foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier)))
                {
                    if (rule.AccessControlType != AccessControlType.Allow) continue;
                    string sid = rule.IdentityReference.Value;
                    const FileSystemRights writes = FileSystemRights.Write | FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
                    if (sid != "S-1-5-18" && sid != "S-1-5-32-544" && (rule.FileSystemRights & writes) != 0) throw new IOException("Installation is writable without administrator rights.");
                    if (sid == "S-1-5-32-545" && (rule.FileSystemRights & FileSystemRights.ReadAndExecute) == FileSystemRights.ReadAndExecute) readable = true;
                }
                if (!readable) throw new IOException("Ordinary users cannot read/execute an installation entry.");
            }
            Console.WriteLine("Verified " + manifest.Count + " manifest files and " + paths.Length + " ACL objects.");
        }

        // Historical installers protected the root DACL but did not normalize
        // the owner on every existing descendant. That tree is input to an
        // upgrade, not the new trusted installation. Validate every byte/name
        // here, then harden it only after it has moved to the transaction-owned
        // backup location. New trees, uninstall and cleanup still use the strict
        // AuditInstalled contract above.
        internal static string AuditUpgradeSource(string root)
        {
            root = CheckPath(root);
            var manifest = ValidateTree(root, true);
            string digest = TreeDigest(root);
            Console.WriteLine("Verified legacy upgrade source: " + manifest.Count + " manifest files; ACL normalization pending after protected move.");
            return digest;
        }

        internal static void PrepareLegacyRollback(string root, string expectedDigest)
        {
            root = CheckPath(root);
            if (TreeDigest(root) != expectedDigest) throw new IOException("Legacy rollback bytes changed before ACL normalization: " + root);
            ProtectAndUnblock(root);
            AuditInstalled(root);
            if (TreeDigest(root) != expectedDigest) throw new IOException("Legacy rollback bytes changed during ACL normalization: " + root);
        }

        internal static IEnumerable<string> TreeFiles(string root)
        {
            var queue = new Queue<string>(); queue.Enqueue(CheckPath(root));
            while (queue.Count > 0)
                foreach (string entry in Directory.GetFileSystemEntries(queue.Dequeue()))
                {
                    var attributes = File.GetAttributes(entry);
                    if ((attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("Payload link rejected.");
                    if ((attributes & FileAttributes.Directory) != 0) queue.Enqueue(entry); else yield return entry;
                }
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool DeleteFile(string path);

        internal static void ProtectAndUnblock(string root)
        {
            var files = TreeFiles(root).ToArray();
            Directory.SetAccessControl(root, DirectoryAcl(true));
            // Staging descendants were created protected/admin-only. They must
            // explicitly receive the final read/execute ACL too, not just the root.
            foreach (string directory in Directory.EnumerateDirectories(root, "*", SearchOption.AllDirectories))
                Directory.SetAccessControl(directory, DirectoryAcl(true));
            foreach (string path in files)
            {
                var acl = new FileSecurity(); acl.SetAccessRuleProtection(true, false); acl.SetOwner(new SecurityIdentifier("S-1-5-32-544"));
                foreach (string sid in new[] { "S-1-5-18", "S-1-5-32-544", "S-1-5-32-545" })
                    acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid), sid.EndsWith("-545", StringComparison.Ordinal) ? FileSystemRights.ReadAndExecute : FileSystemRights.FullControl, AccessControlType.Allow));
                File.SetAccessControl(path, acl);
                SetupProgress.Tick();
                if (!DeleteFile(path + ":Zone.Identifier") && Marshal.GetLastWin32Error() != 2)
                    throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(), "Cannot remove product download-zone metadata.");
            }
        }
    }
}
