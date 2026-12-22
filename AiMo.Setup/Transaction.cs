// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using Microsoft.Win32;
using AiMo.Common.Installation;
using Newtonsoft.Json.Linq;

namespace AiMo.Setup
{
    // Persistent intent precedes each live-tree/metadata mutation.
    internal static class Transaction
    {
        internal static bool Install(string source, string destination, string uninstaller, string version, string? allowedDrives)
        {
            SetupCheckpoint.Hit("entry");
            source = Files.CheckPath(source); destination = Files.CheckPath(destination); uninstaller = Files.CheckPath(uninstaller);
            if (!Path.GetFileName(destination).Equals("AiMoOutput", StringComparison.OrdinalIgnoreCase) ||
                !Regex.IsMatch(version, @"^\d{1,9}\.\d{1,9}\.\d{1,9}\.\d{1,9}$")) throw new IOException("Invalid installation root or version.");
            // Check shared metadata trust before creating a journal or switching
            // any product files, not after registration has partially completed.
            bool shortcutSkipped = false;
            try { Recovery.ValidateShortcutLocation(); }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.Security.SecurityException)
            {
                shortcutSkipped = true;
                Console.WriteLine("setup_warning: public_shortcut_skipped; " + error.Message);
                Console.WriteLine("Launch AiMo from " + Path.Combine(destination, "AiMo.Launcher.exe"));
            }
            // Ticks: one per hashed, copied, protected or audited entry (see Files); upgrades re-verify the old tree.
            long files = File.ReadLines(Path.Combine(source, "SHA256SUMS")).LongCount();
            bool upgrade = Directory.Exists(destination);
            SetupProgress.Phase("verify", 0, 15, files * (upgrade ? 3 : 1));
            Files.ValidateTree(source);
            if (Directory.Exists(destination) && (!File.Exists(Path.Combine(destination, "AiMo.Launcher.exe")) ||
                !File.Exists(Path.Combine(destination, "SHA256SUMS")))) throw new IOException("Unrecognized existing installation.");
            string id = Guid.NewGuid().ToString("N"), staging = destination + ".staging-" + id, backup = destination + ".backup-" + id;
            if (Directory.Exists(staging) || Directory.Exists(backup)) throw new IOException("Transaction staging already exists.");
            string? oldHash = null;
            if (Directory.Exists(destination)) oldHash = Files.AuditUpgradeSource(destination);
            var journal = new SetupJournalSession(JournalStorage.Open(true)!, new SetupJournalRecord
            {
                Id = id, Destination = destination, Version = version, ManifestHash = Files.Digest(Path.Combine(source, "SHA256SUMS")),
                OldTreeHash = oldHash, CreatedUtc = DateTimeOffset.UtcNow.ToString("o"),
                PublicShortcutSkipped = shortcutSkipped,
            });
            Console.WriteLine("Setup transaction=" + id);
            SetupCheckpoint.Hit("journal-created");
            bool commitAttempted = false;
            using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            {
                try
                {
                    int operation = journal.Intent("preparing", new SetupStep { Kind = "create-staging" });
                    SetupCheckpoint.Hit("staging-intent");
                    Directory.CreateDirectory(staging, Files.DirectoryAcl(false));
                    SetupCheckpoint.Hit("staging-created-before-ack");
                    journal.Complete("preparing", operation);
                    SetupProgress.Phase("copy", 15, 45, files * 2);
                    foreach (string file in Files.TreeFiles(source))
                    {
                        SetupProgress.Tick();
                        string target = Path.Combine(staging, file.Substring(source.Length + 1));
                        Directory.CreateDirectory(Path.GetDirectoryName(target)!, Files.DirectoryAcl(false));
                        File.Copy(file, target, false);
                    }
                    Files.ValidateTree(staging);
                    File.Copy(uninstaller, Path.Combine(staging, "Uninstall.exe"));
                    File.WriteAllText(Path.Combine(staging, "installed-release.txt"), version);
                    string keyFile = Path.Combine(Program.Home, "update-public.pem");
                    if (File.Exists(keyFile)) { Files.CheckPath(keyFile); File.Copy(keyFile, Path.Combine(staging, "update-public.pem")); }
                    SetupProgress.Phase("protect", 45, 60, files * 2);
                    Files.ProtectAndUnblock(staging);
                    journal.Save("prepared", r => r.NewTreeHash = Files.TreeDigest(staging));
                    SetupCheckpoint.Hit("prepared");
                    SetupProgress.Phase("switch", 60, 70, upgrade ? files * 5 : 1);
                    // Recheck immediately before replacing any product files.
                    Program.CheckBusy(0);
                    if (Directory.Exists(destination))
                    {
                        if (Files.TreeDigest(destination) != oldHash) throw new IOException("Old program changed during preparation.");
                        operation = journal.Intent("old-move-intent", new SetupStep { Kind = "move-old" });
                        SetupCheckpoint.Hit("old-move-intent");
                        Directory.Move(destination, backup);
                        SetupCheckpoint.Hit("old-moved-before-ack");
                        // The previous public installer left descendant owners as
                        // the installing account. Once the exact old bytes have
                        // moved out of the live path, make the rollback tree
                        // administrator-controlled before acknowledging the move.
                        Files.PrepareLegacyRollback(backup, oldHash!);
                        journal.Complete("old-moved", operation);
                        SetupCheckpoint.Hit("old-moved");
                    }
                    else if (oldHash != null) throw new IOException("Old installation disappeared during preparation.");
                    operation = journal.Intent("new-move-intent", new SetupStep { Kind = "move-new" });
                    SetupCheckpoint.Hit("new-move-intent");
                    Directory.Move(staging, destination);
                    SetupCheckpoint.Hit("new-moved-before-ack");
                    journal.Complete("new-active", operation);
                    SetupCheckpoint.Hit("new-active");
                    foreach (string major in new[] { "7", "8" })
                    using (var installed = machine.OpenSubKey(@"Software\McNeel\Rhinoceros\" + major + @".0\Install"))
                    {
                        if (installed == null) continue;
                        string path = @"Software\McNeel\Rhinoceros\" + major + @".0\Plug-ins\38d7b5db-b410-4490-b7b3-6bd7c21dfd0a";
                        SetValue(machine, journal, path, "Name", "AiMo");
                        SetValue(machine, journal, path, "FileName", Path.Combine(destination, major == "7" ? "net48" : "net8", "AiMo.Rhino.rhp"));
                    }
                    SetValue(machine, journal, @"Software\AiMoOutput", "InstallDir", destination);
                    string uninstall = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\AiMoOutput";
                    SetValue(machine, journal, uninstall, "DisplayName", "AiMoOutput");
                    SetValue(machine, journal, uninstall, "DisplayVersion", version);
                    SetValue(machine, journal, uninstall, "UninstallString", Program.Quote(Path.Combine(destination, "Uninstall.exe")));
                    SetValue(machine, journal, uninstall, "DisplayIcon", Path.Combine(destination, "AiMo.Launcher.exe"));
                    if (!shortcutSkipped)
                    {
                    string menu = Files.CheckPath(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms), "AiMo"));
                    string shortcutPath = Files.CheckPath(Path.Combine(menu, "AiMo.lnk"));
                    byte[]? before = File.Exists(shortcutPath) ? File.ReadAllBytes(shortcutPath) : null;
                    string scratch = Files.NewScratch();
                    byte[] desired;
                    object shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell")!)!;
                    object? shortcut = null;
                    try
                    {
                        string candidate = Path.Combine(scratch, "AiMo.lnk");
                        shortcut = shell.GetType().InvokeMember("CreateShortcut", System.Reflection.BindingFlags.InvokeMethod, null, shell, new object[] { candidate });
                        shortcut!.GetType().InvokeMember("TargetPath", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { Path.Combine(destination, "AiMo.Launcher.exe") });
                        shortcut.GetType().InvokeMember("WorkingDirectory", System.Reflection.BindingFlags.SetProperty, null, shortcut, new object[] { destination });
                        shortcut.GetType().InvokeMember("Save", System.Reflection.BindingFlags.InvokeMethod, null, shortcut, null);
                        desired = File.ReadAllBytes(candidate);
                    }
                    finally { if (shortcut != null) Marshal.FinalReleaseComObject(shortcut); Marshal.FinalReleaseComObject(shell); Files.Cleanup(scratch); }
                    operation = journal.Intent("registering", new SetupStep { Kind = "shortcut", Before = before == null ? null : new JValue(Convert.ToBase64String(before)), After = Path.Combine(destination, "AiMo.Launcher.exe"), AfterBytes = Convert.ToBase64String(desired) });
                    Directory.CreateDirectory(menu);
                    byte[]? observed = File.Exists(shortcutPath) ? File.ReadAllBytes(shortcutPath) : null;
                    if (before == null ? observed != null : observed == null || !before.SequenceEqual(observed)) throw new IOException("Shortcut changed before publication.");
                    Recovery.WriteShortcut(shortcutPath, desired, id);
                    journal.Complete("registering", operation);
                    }
                    SetupProgress.Phase("audit", 70, 88, files * 3);
                    Files.AuditInstalled(destination);
                    if (Files.TreeDigest(destination) != journal.Snapshot.NewTreeHash) throw new IOException("Installed tree identity differs from prepared tree.");
                    journal.Save("verified");
                    SetupCheckpoint.Hit("verified");
                    commitAttempted = true;
                    journal.Save("committed");
                    SetupCheckpoint.Hit("committed");
                    Console.WriteLine("Product installation and registration completed.");
                    SetupProgress.Phase("cleanup", 88, 94, upgrade ? files : 1);
                    // Cleanup errors must not enter the pre-commit rollback path.
                    try { Cleanup.Run(id); }
                    catch (Exception error) { Console.Error.WriteLine("Installation committed; cleanup_pending: " + id + "; " + error.Message); }
                }
                catch
                {
                    // A failure after attempting publication can leave either a
                    // verified or a committed record. Never roll back a possibly
                    // committed installation based only on the in-memory revision.
                    if (commitAttempted)
                    {
                        Console.Error.WriteLine("Commit acknowledgement uncertain; verified new files and recovery material retained. Inspect transaction " + id);
                        throw;
                    }
                    try { Recovery.Run(id); }
                    catch (Exception error) { Console.Error.WriteLine("Recovery incomplete; keep all recovery material. " + error.Message); }
                    throw;
                }
            }
            SetupProgress.Phase("sandbox", 94, 100, 1);
            try { SandboxRuntime.InitializeAllowedWorkspaceDrives(allowedDrives); }
            catch (Exception error) { SandboxRuntime.Log("setup_warning: allowed-workspace-drives; " + error.Message); }
            try { SandboxRuntime.Install(destination); }
            catch (Exception error) { SandboxRuntime.Log("setup_warning: sandbox-install; " + error.Message); }
            SetupProgress.Phase("done", 100, 100, 1);
            return shortcutSkipped;
        }

        private static void SetValue(RegistryKey machine, SetupJournalSession journal, string path, string name, string value)
        {
            bool keyExisted;
            object? previous;
            RegistryValueKind kind;
            using (var key = machine.OpenSubKey(path))
            {
                keyExisted = key != null;
                previous = key?.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
                kind = previous == null ? RegistryValueKind.String : key!.GetValueKind(name);
            }
            int operation = journal.Intent("registering", new SetupStep
            {
                Kind = "registry", Key = path, Name = name, KeyExisted = keyExisted, ValueExisted = previous != null,
                ValueKind = (int)kind, Before = previous == null ? null : previous is byte[] bytes ? new JValue(Convert.ToBase64String(bytes)) : JToken.FromObject(previous), After = value,
            });
            SetupCheckpoint.Hit("registry-intent:" + name);
            using (var key = machine.CreateSubKey(path)!)
            {
                key.SetValue(name, value, RegistryValueKind.String);
            }
            SetupCheckpoint.Hit("registry-written:" + name);
            journal.Complete("registering", operation);
        }
    }
}
