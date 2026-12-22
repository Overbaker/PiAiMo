// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using Microsoft.Win32;
using Newtonsoft.Json.Linq;
using AiMo.Common.Installation;

namespace AiMo.Setup
{
    internal static class UninstallTransaction
    {
        internal static void Run(string destination)
        {
            SetupCheckpoint.Hit("entry");
            destination = Files.CheckPath(destination);
            if (!Path.GetFileName(destination).Equals("AiMoOutput", StringComparison.OrdinalIgnoreCase)) throw new IOException("Uninstall root is not AiMoOutput.");
            if (!Directory.Exists(destination))
            {
                if (File.Exists(destination)) throw new IOException("Uninstall root is a file.");
                using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
                    if (Matches(machine, @"Software\AiMoOutput", "InstallDir", destination) ||
                        Matches(machine, @"Software\Microsoft\Windows\CurrentVersion\Uninstall\AiMoOutput", "UninstallString", Program.Quote(Path.Combine(destination, "Uninstall.exe"))))
                        throw new SetupFailure(11, "Program files are missing but registration remains; inspect recovery state before removing records.");
                Console.WriteLine("No installed program tree remains at the requested root."); return;
            }
            Program.CheckBusy(0); Files.AuditInstalled(destination);
            string version = File.ReadAllText(Path.Combine(destination, "installed-release.txt"));
            var record = new SetupJournalRecord
            {
                Operation = "uninstall", Id = Guid.NewGuid().ToString("N"), Destination = destination, Version = version,
                OldTreeHash = Files.TreeDigest(destination), ManifestHash = Files.Digest(Path.Combine(destination, "SHA256SUMS")),
                CreatedUtc = DateTimeOffset.UtcNow.ToString("o"),
            };
            SetupStep? shortcut = null;
            try { shortcut = Recovery.OwnedShortcutRemoval(destination, version); }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is System.Security.SecurityException)
            { Console.WriteLine("Public shortcut preserved: " + error.Message); }
            record.PublicShortcutSkipped = shortcut == null;
            var journal = new SetupJournalSession(JournalStorage.Open(true)!, record);
            bool commitAttempted = false;
            Console.WriteLine("Uninstall transaction=" + record.Id);
            SetupCheckpoint.Hit("uninstall-journal-created");
            try
            {
                journal.Save("prepared");
                Program.CheckBusy(0);
                if (Files.TreeDigest(destination) != record.OldTreeHash) throw new IOException("Installed tree changed before uninstall.");
                int move = journal.Intent("old-move-intent", new SetupStep { Kind = "move-old" });
                SetupCheckpoint.Hit("uninstall-move-intent");
                Directory.Move(destination, record.Backup);
                SetupCheckpoint.Hit("uninstall-moved-before-ack");
                journal.Complete("old-moved", move);
                journal.Save("registering");
                using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
                {
                    foreach (string major in new[] { "7", "8" })
                    {
                        string key = @"Software\McNeel\Rhinoceros\" + major + @".0\Plug-ins\38d7b5db-b410-4490-b7b3-6bd7c21dfd0a";
                        if (!Matches(machine, key, "FileName", SetupJournalCodec.ExpectedRegistryValue(record, key, "FileName"))) continue;
                        RemoveValue(machine, journal, key, "Name");
                        RemoveValue(machine, journal, key, "FileName");
                    }
                    const string product = @"Software\AiMoOutput";
                    const string uninstall = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\AiMoOutput";
                    if (Matches(machine, product, "InstallDir", destination))
                    {
                        if (Matches(machine, uninstall, "UninstallString", SetupJournalCodec.ExpectedRegistryValue(record, uninstall, "UninstallString")))
                            foreach (string name in new[] { "DisplayName", "DisplayVersion", "DisplayIcon", "UninstallString" }) RemoveValue(machine, journal, uninstall, name);
                        RemoveValue(machine, journal, product, "InstallDir");
                    }
                    if (shortcut != null)
                    {
                        int index = journal.Intent("registering", shortcut);
                        SetupCheckpoint.Hit("uninstall-shortcut-intent");
                        Recovery.ApplyShortcutRemoval(shortcut);
                        SetupCheckpoint.Hit("uninstall-shortcut-removed");
                        journal.Complete("registering", index);
                    }
                    foreach (var step in journal.Snapshot.Steps.Where(s => s.Kind == "registry-remove"))
                        using (var key = machine.OpenSubKey(step.Key!))
                            if (key?.GetValue(step.Name!, null, RegistryValueOptions.DoNotExpandEnvironmentNames) != null) throw new IOException("Removed registration reappeared.");
                }
                if (shortcut != null && (File.Exists(Recovery.ShortcutPath()) || Directory.Exists(Recovery.ShortcutPath()))) throw new IOException("Removed shortcut reappeared.");
                if (Directory.Exists(destination) || File.Exists(destination) || Files.TreeDigest(record.Backup) != record.OldTreeHash)
                    throw new IOException("Uninstall file layout changed.");
                journal.Save("verified"); SetupCheckpoint.Hit("uninstall-verified");
                commitAttempted = true; journal.Save("committed"); SetupCheckpoint.Hit("uninstall-committed");
                // Only a committed uninstall removes the sandbox; the moved tree still holds the CLI until cleanup.
                SandboxRuntime.Uninstall(record.Backup);
                try { Cleanup.Run(record.Id); }
                catch (Exception error) { Console.Error.WriteLine("Uninstall committed; cleanup_pending: " + record.Id + "; " + error.Message); }
            }
            catch
            {
                if (!commitAttempted)
                    try { Recovery.Run(record.Id); }
                    catch (Exception error) { Console.Error.WriteLine("Uninstall recovery incomplete; preserve all material. " + error.Message); }
                else Console.Error.WriteLine("Uninstall commit acknowledgement uncertain; do not roll back from memory.");
                throw;
            }
        }

        private static bool Matches(RegistryKey machine, string path, string name, string expected)
        {
            using (var key = machine.OpenSubKey(path))
                return key?.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames) is string value &&
                    key.GetValueKind(name) == RegistryValueKind.String && value == expected;
        }

        private static void RemoveValue(RegistryKey machine, SetupJournalSession journal, string path, string name)
        {
            string expected = SetupJournalCodec.ExpectedRegistryValue(journal.Snapshot, path, name);
            if (!Matches(machine, path, name, expected)) { Console.WriteLine("Registration preserved: " + path + " / " + name); return; }
            int index = journal.Intent("registering", new SetupStep { Kind = "registry-remove", Key = path, Name = name,
                KeyExisted = true, ValueExisted = true, ValueKind = 1, Before = new JValue(expected) });
            SetupCheckpoint.Hit("uninstall-registry-intent:" + name);
            using (var key = machine.OpenSubKey(path, true))
            {
                if (key == null || !Matches(machine, path, name, expected)) throw new IOException("Registration changed before removal.");
                key.DeleteValue(name, false); key.Flush();
            }
            SetupCheckpoint.Hit("uninstall-registry-removed:" + name);
            journal.Complete("registering", index);
        }
    }
}
