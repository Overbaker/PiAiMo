// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using AiMo.Common.Installation;
using Microsoft.Win32;

namespace AiMo.Setup
{
    internal static class Cleanup
    {
        internal static void Pending()
        {
            var records = JournalStorage.Open(false)?.ReadAll();
            if (records == null) return;
            bool incomplete = false;
            foreach (var record in records.Where(r => r.Stage == "committed" || r.Stage == "cleanup-pending"))
                try { Run(record.Id); }
                catch (Exception error) { incomplete = true; Console.Error.WriteLine("cleanup_pending: " + record.Id + "; " + error.Message); }
            if (incomplete) throw new SetupFailure(11, "The installed version remains committed; resolve pending cleanup before starting another installation.");
        }

        // Caller holds Global\AiMoOutput.Installation and is already elevated.
        internal static void Run(string id)
        {
            SetupCheckpoint.Hit("entry");
            JournalStorage.RequireNoInterruptedTransaction();
            var store = JournalStorage.Open(false) ?? throw new IOException("No cleanup journal exists.");
            var journal = new SetupJournalSession(store, id); var record = journal.Snapshot;
            if (record.Stage == "done") return; // terminal retry never touches files
            if (record.Stage != "committed" && record.Stage != "cleanup-pending") throw new IOException("Transaction is not committed for cleanup.");
            if (record.Stage == "committed") { journal.Save("cleanup-pending"); record = journal.Snapshot; }
            Program.CheckBusy(0);
            if (record.Operation == "uninstall") { RemoveCommittedTree(journal, record); return; }
            Files.AuditInstalled(record.Destination);
            using (var active = new CleanupTree(record.Destination, false))
            {
                string activeHash = active.Digest();
                if (activeHash != record.NewTreeHash) throw new IOException("Active installation changed; keep recovery material.");
                // A successful new-tree move consumes staging. An unexpected
                // staging/failed object is a conflict, never a wildcard cleanup target.
                RequireAbsent(record.Staging); RequireAbsent(record.Failed);
                Files.CheckPath(record.Backup);
                if (File.Exists(record.Backup)) throw new IOException("Backup path is a file.");
                if (!Directory.Exists(record.Backup))
                {
                    if (record.OldTreeHash != null && record.CleanupEntries == null) throw new IOException("Old backup disappeared without persisted cleanup evidence.");
                    active.CheckNames(); journal.Save("done"); return;
                }
                using (var backup = new CleanupTree(record.Backup, true))
                {
                    var observed = backup.Snapshot();
                    SetupCleanupInventory inventory;
                    if (record.CleanupEntries == null)
                    {
                        inventory = SetupCleanupInventory.Capture(record, record.Backup, observed);
                        journal.Save("cleanup-pending", r => r.CleanupEntries = inventory.Entries.ToDictionary(p => p.Key, p => p.Value, StringComparer.Ordinal));
                        record = journal.Snapshot;
                    }
                    SetupCheckpoint.Hit("cleanup-inventory");
                    inventory = SetupCleanupInventory.FromJournal(record);
                    string[] remaining = inventory.Remaining(record, record.Backup, activeHash, observed);
                    var original = inventory.Entries;
                    backup.CheckNames(); active.CheckNames();
                    foreach (string relative in remaining)
                    {
                        backup.Delete(relative, original[relative]);
                        SetupCheckpoint.Hit("cleanup-deleted:" + relative);
                    }
                    backup.CheckNames(); active.CheckNames();
                    backup.Delete("", null);
                }
                RequireAbsent(record.Backup); RequireAbsent(record.Staging); RequireAbsent(record.Failed);
                SetupCheckpoint.Hit("cleanup-root-deleted");
                active.CheckNames(); journal.Save("done");
                Console.WriteLine("Cleanup completed for transaction " + id + ".");
            }
        }

        private static void RequireAbsent(string path)
        {
            Files.CheckPath(path);
            if (File.Exists(path) || Directory.Exists(path)) throw new IOException("Unexpected transaction material at " + path);
        }

        private static void RemoveCommittedTree(SetupJournalSession journal, SetupJournalRecord record)
        {
            RequireAbsent(record.Destination); RequireAbsent(record.Staging); RequireAbsent(record.Failed);
            Files.CheckPath(record.Backup);
            if (File.Exists(record.Backup)) throw new IOException("Removal backup path is a file.");
            if (!Directory.Exists(record.Backup))
            {
                if (record.CleanupEntries == null) throw new IOException("Removal backup disappeared without cleanup evidence.");
                RemoveLauncherRequest();
                journal.Save("done"); return;
            }
            using (var backup = new CleanupTree(record.Backup, true))
            {
                var observed = backup.Snapshot();
                if (record.CleanupEntries == null)
                {
                    var captured = SetupCleanupInventory.Capture(record, record.Backup, observed);
                    journal.Save("cleanup-pending", r => r.CleanupEntries = captured.Entries.ToDictionary(p => p.Key, p => p.Value, StringComparer.Ordinal));
                    record = journal.Snapshot;
                }
                SetupCheckpoint.Hit("uninstall-cleanup-inventory");
                var inventory = SetupCleanupInventory.FromJournal(record);
                var original = inventory.Entries;
                var remaining = inventory.Remaining(record, record.Backup, null, observed);
                backup.CheckNames(); RequireAbsent(record.Destination);
                foreach (string relative in remaining)
                {
                    RequireAbsent(record.Destination);
                    backup.Delete(relative, original[relative]);
                    SetupCheckpoint.Hit("uninstall-cleanup-deleted:" + relative);
                }
                backup.CheckNames(); backup.Delete("", null);
            }
            RequireAbsent(record.Destination); RequireAbsent(record.Backup);
            SetupCheckpoint.Hit("uninstall-cleanup-root-deleted");
            RemoveLauncherRequest();
            journal.Save("done");
            Console.WriteLine("Uninstall cleanup completed for transaction " + record.Id + ".");
        }

        // Irreversible removal belongs to committed uninstall cleanup. Failure leaves
        // cleanup-pending, and retries (including an already removed backup) repeat it.
        private static void RemoveLauncherRequest()
        {
            using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            {
                machine.DeleteSubKeyTree(@"Software\AiMo\LauncherRequest", false);
                SetupCheckpoint.Hit("uninstall-launcher-request-removed");
                bool empty;
                using (var parent = machine.OpenSubKey(@"Software\AiMo"))
                    empty = parent != null && parent.SubKeyCount == 0 && parent.ValueCount == 0;
                // NSIS /ifempty preserves a parent containing either values or subkeys.
                if (empty) machine.DeleteSubKey(@"Software\AiMo", false);
                machine.Flush();
                SetupCheckpoint.Hit("uninstall-launcher-request-cleaned");
            }
        }
    }
}
