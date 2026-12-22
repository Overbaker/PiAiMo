// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32;
using Newtonsoft.Json.Linq;
using AiMo.Common.Installation;

namespace AiMo.Setup
{
    // Called only by the elevated entry (or Install exception path) while holding
    // Global\AiMoOutput.Installation. Never deletes recovery material.
    internal static class Recovery
    {
        internal static void Pending()
        {
            var pending = JournalStorage.Open(false)?.ReadAll().Where(r => r.BlocksMutation).ToArray();
            if (pending == null || pending.Length == 0) return;
            if (pending.Length != 1) throw new IOException("Multiple interrupted transactions require individual inspection.");
            Run(pending[0].Id);
        }

        internal static void Run(string id)
        {
            var store = JournalStorage.Open(false) ?? throw new IOException("No installer journal exists.");
            var journal = new SetupJournalSession(store, id);
            var record = journal.Snapshot;
            if (record.Stage == "committed" || record.Stage == "cleanup-pending" || record.Stage == "done")
                throw new SetupFailure(11, "Transaction is already committed; use cleanup, not recovery.");
            Program.CheckBusy(0);
            var plan = ObserveTrees(record);
            using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            {
                // Check *all* metadata before the first restore, then check each
                // again immediately before writing. Conflicts never authorize moves.
                for (int i = record.Steps.Count - 1; i >= 0; i--) RestoreMetadata(machine, record, i, false);
                if (record.Stage == "rolled-back")
                {
                    if (plan.MoveNewAside || plan.RestoreOld) throw new IOException("Terminal recovery layout changed.");
                    return;
                }
                journal.Save("rolling-back");
                for (int i = record.Steps.Count - 1; i >= 0; i--) RestoreMetadata(machine, record, i, true);
                plan = ObserveTrees(record);
                if (plan.MoveNewAside) Directory.Move(record.Destination, record.Failed);
                plan = ObserveTrees(record);
                if (plan.RestoreOld) Directory.Move(record.Backup, record.Destination);
                plan = ObserveTrees(record);
                if (plan.MoveNewAside || plan.RestoreOld) throw new IOException("Recovery did not reach the original layout.");
                journal.Save("rolled-back");
                Console.WriteLine("Transaction " + id + " restored; retained recovery files are not cleanup completion.");
            }
        }

        private static SetupRecoveryPlan ObserveTrees(SetupJournalRecord record)
        {
            string? Observe(string path, bool complete)
            {
                Files.CheckPath(path);
                if (File.Exists(path)) throw new IOException("A file occupies a transaction directory.");
                if (!Directory.Exists(path)) return null;
                string digest = Files.TreeDigest(path);
                // A crash can occur after moving a legacy installation but
                // before its ACL normalization is acknowledged. Content identity
                // authorizes only this idempotent hardening step; an unknown tree
                // is never adopted or overwritten.
                if (record.OldTreeHash != null && digest == record.OldTreeHash &&
                    (string.Equals(path, record.Destination, StringComparison.OrdinalIgnoreCase) ||
                     string.Equals(path, record.Backup, StringComparison.OrdinalIgnoreCase)))
                    Files.PrepareLegacyRollback(path, record.OldTreeHash);
                else if (complete) Files.AuditInstalled(path);
                // TreeFiles also rejects links in incomplete staging.
                return Files.TreeDigest(path);
            }
            return SetupRecoveryPlan.Create(record, Observe(record.Destination, true),
                Observe(record.Staging, record.NewTreeHash != null), Observe(record.Backup, true), Observe(record.Failed, true));
        }

        private static void RestoreMetadata(RegistryKey machine, SetupJournalRecord record, int index, bool write)
        {
            var step = record.Steps[index];
            if (step.Kind == "registry" || step.Kind == "registry-remove")
            {
                using (var key = machine.OpenSubKey(step.Key!, write))
                {
                    object? current = key?.GetValue(step.Name!, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
                    int kind = current == null ? 0 : (int)key!.GetValueKind(step.Name!);
                    var token = current == null ? null : current is byte[] bytes ? new JValue(Convert.ToBase64String(bytes)) : JToken.FromObject(current);
                    var decision = SetupMetadataRecovery.Registry(record, index, current != null, kind, token);
                    if (decision == SetupRestoreDecision.Conflict) throw new IOException("Registry recovery conflict at " + step.Key + " / " + step.Name);
                    if (!write || decision == SetupRestoreDecision.AlreadyRestored) return;
                    if (key == null) throw new IOException("Registry key disappeared outside the recorded transaction.");
                    if (step.ValueExisted) key!.SetValue(step.Name!, RegistryBefore(step), (RegistryValueKind)step.ValueKind);
                    else key!.DeleteValue(step.Name!, false);
                    key!.Flush();
                }
                // Preserve the key itself: another actor may have created it or
                // added unrelated values. Restoring our value is sufficient.
            }
            else if (step.Kind == "shortcut" || step.Kind == "shortcut-remove")
            {
                string path = ShortcutPath();
                CheckShortcutAccess(path);
                byte[]? before = step.Before == null || step.Before.Type == JTokenType.Null ? null : Convert.FromBase64String(step.Before.Value<string>()!);
                byte[]? current = File.Exists(path) ? File.ReadAllBytes(path) : null;
                if (Equal(before, current)) return;
                if (step.Kind == "shortcut-remove")
                {
                    if (current != null) throw new IOException("Removed shortcut was replaced externally.");
                    if (write) WriteShortcut(path, before!, record.Id);
                    return;
                }
                if (current == null || step.AfterBytes == null || !Equal(current, Convert.FromBase64String(step.AfterBytes)))
                    throw new IOException("Shortcut recovery conflict; exact desired bytes unavailable or changed.");
                if (!write) return;
                if (before == null) File.Delete(path);
                else WriteShortcut(path, before, record.Id);
            }
        }

        private static object RegistryBefore(SetupStep step)
        {
            switch (step.ValueKind)
            {
                case 1: case 2: return step.Before!.Value<string>()!;
                case 4: return step.Before!.Value<int>();
                case 11: return step.Before!.Value<long>();
                case 7: return step.Before!.ToObject<string[]>()!;
                case 3: case -1: return Convert.FromBase64String(step.Before!.Value<string>()!);
                default: throw new IOException("Unsupported original registry value.");
            }
        }

        internal static string ShortcutPath() => Files.CheckPath(Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms), "AiMo", "AiMo.lnk"));

        internal static void ValidateShortcutLocation() => CheckShortcutAccess(ShortcutPath());

        internal static SetupStep? OwnedShortcutRemoval(string destination, string version)
        {
            var records = JournalStorage.Open(false)?.ReadAll().Where(r => r.Operation == "install" && r.Destination == destination &&
                r.Version == version && (r.Stage == "done" || r.Stage == "committed" || r.Stage == "cleanup-pending")).ToArray();
            if (records == null || records.Length != 1 || records[0].PublicShortcutSkipped) return null;
            var steps = records[0].Steps.Where(s => s.Kind == "shortcut" && s.Completed).ToArray();
            if (steps.Length != 1 || steps[0].AfterBytes == null) return null;
            string path = ShortcutPath(); CheckShortcutAccess(path);
            if (!File.Exists(path)) return null;
            byte[] before = File.ReadAllBytes(path);
            if (!Equal(before, Convert.FromBase64String(steps[0].AfterBytes!))) return null;
            return new SetupStep { Kind = "shortcut-remove", Before = new JValue(Convert.ToBase64String(before)), After = destination + @"\AiMo.Launcher.exe" };
        }

        internal static void ApplyShortcutRemoval(SetupStep step)
        {
            string path = ShortcutPath(); CheckShortcutAccess(path);
            if (!File.Exists(path) || !Equal(File.ReadAllBytes(path), Convert.FromBase64String(step.Before!.Value<string>()!)))
                throw new IOException("Shortcut changed before removal.");
            File.Delete(path);
        }


        internal static void WriteShortcut(string path, byte[] bytes, string id)
        {
            Files.CheckPath(path);
            CheckShortcutAccess(path);
            string temporary = Files.CheckPath(path + "." + id + ".tmp");
            CheckShortcutAccess(temporary);
            // A previous interrupted publication may leave these exact bytes.
            // Never overwrite a different file just because its name matches.
            if (File.Exists(temporary))
            {
                if (!Equal(File.ReadAllBytes(temporary), bytes)) throw new IOException("Shortcut temporary content conflict.");
            }
            else using (var output = new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough))
            { output.Write(bytes, 0, bytes.Length); output.Flush(true); }
            if (File.Exists(path)) File.Replace(temporary, path, null); else File.Move(temporary, path);
        }

        private static void CheckShortcutAccess(string path)
        {
            const string trustedInstaller = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464";
            string root = Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms);
            for (string? cursor = path; cursor != null; cursor = Path.GetDirectoryName(cursor))
            {
                if (Directory.Exists(cursor) || File.Exists(cursor))
                {
                    FileSystemSecurity acl = Directory.Exists(cursor) ? (FileSystemSecurity)Directory.GetAccessControl(cursor) : File.GetAccessControl(cursor);
                    string owner = acl.GetOwner(typeof(SecurityIdentifier)).Value;
                    if (owner != "S-1-5-18" && owner != "S-1-5-32-544" && owner != trustedInstaller)
                        throw new IOException("Shortcut location has an untrusted owner: path=" + cursor + "; owner=" + owner);
                    foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier)))
                    {
                        string sid = rule.IdentityReference.Value;
                        const FileSystemRights writes = FileSystemRights.Write | FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
                        if (rule.AccessControlType == AccessControlType.Allow && (rule.FileSystemRights & writes) != 0 &&
                            sid != "S-1-5-18" && sid != "S-1-5-32-544" && sid != trustedInstaller &&
                            !(sid == "S-1-3-0" && (rule.PropagationFlags & PropagationFlags.InheritOnly) != 0))
                            throw new IOException("Shortcut location is writable by another principal: path=" + cursor + "; sid=" + sid +
                                "; rights=" + rule.FileSystemRights + "; inheritance=" + rule.InheritanceFlags + "; propagation=" + rule.PropagationFlags);
                    }
                }
                if (string.Equals(cursor, root, StringComparison.OrdinalIgnoreCase)) return;
            }
            throw new IOException("Shortcut location is outside CommonPrograms.");
        }

        private static bool Equal(byte[]? first, byte[]? second) => first == null ? second == null : second != null && first.SequenceEqual(second);
    }
}
