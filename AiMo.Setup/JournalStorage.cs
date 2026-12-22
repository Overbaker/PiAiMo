// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Principal;
using AiMo.Common.Installation;

namespace AiMo.Setup
{
    internal static class JournalStorage
    {
        private static string Root => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "AiMo", "Installer", "transactions");

        internal static SetupJournalStore? Open(bool create)
        {
            string common = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
            string path = common;
            foreach (string part in new[] { "AiMo", "Installer", "transactions" })
            {
                path = Files.CheckPath(Path.Combine(path, part));
                if (!Directory.Exists(path))
                {
                    if (!create) return null;
                    Directory.CreateDirectory(path, Files.DirectoryAcl(false));
                }
                AssertControlled(path, part != "AiMo");
            }
            return new SetupJournalStore(path, temporary =>
            {
                var acl = new FileSecurity(); acl.SetAccessRuleProtection(true, false);
                acl.SetOwner(new SecurityIdentifier("S-1-5-32-544"));
                foreach (string sid in new[] { "S-1-5-18", "S-1-5-32-544" })
                    acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid), FileSystemRights.FullControl, AccessControlType.Allow));
                // ACL and owner are set at creation, not repaired after bytes are exposed.
                return new FileStream(temporary, FileMode.CreateNew, FileSystemRights.FullControl, FileShare.None, 4096, FileOptions.WriteThrough, acl);
            }, candidate =>
            {
                Files.CheckPath(candidate);
                if (File.Exists(candidate) || Directory.Exists(candidate)) AssertControlled(candidate, true);
            });
        }

        private static void AssertControlled(string path, bool privateAccess)
        {
            FileSystemSecurity acl = Directory.Exists(path)
                ? (FileSystemSecurity)Directory.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner)
                : File.GetAccessControl(path, AccessControlSections.Access | AccessControlSections.Owner);
            string owner = acl.GetOwner(typeof(SecurityIdentifier)).Value;
            if (owner != "S-1-5-18" && owner != "S-1-5-32-544") throw new SetupFailure(11, "Installer state is not administrator-owned: " + path);
            bool system = false, administrators = false;
            foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier)))
            {
                string sid = rule.IdentityReference.Value;
                if (rule.AccessControlType != AccessControlType.Allow) continue;
                if (sid == "S-1-5-18" && (rule.FileSystemRights & FileSystemRights.FullControl) == FileSystemRights.FullControl) system = true;
                if (sid == "S-1-5-32-544" && (rule.FileSystemRights & FileSystemRights.FullControl) == FileSystemRights.FullControl) administrators = true;
                const FileSystemRights writes = FileSystemRights.Write | FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
                if (sid != "S-1-5-18" && sid != "S-1-5-32-544" && (privateAccess || (rule.FileSystemRights & writes) != 0))
                    throw new SetupFailure(11, "Installer state has an unsafe access rule: " + path);
            }
            if (!system || !administrators) throw new SetupFailure(11, "Installer state access is incomplete: " + path);
        }

        internal static void RequireNoInterruptedTransaction()
        {
            try
            {
                var pending = Open(false)?.ReadAll().Where(r => r.BlocksMutation).ToArray();
                if (pending != null && pending.Length != 0)
                    throw new SetupFailure(11, "Unfinished installation " + pending[0].Id + " (" + pending[0].Stage + "). Inspect installer state at " + Root + "; do not delete recovery files.");
            }
            catch (SetupFailure) { throw; }
            catch (Exception error) { throw new SetupFailure(11, "Cannot validate installer state: " + error.Message); }
        }

        internal static void PrintStatus()
        {
            var records = Open(false)?.ReadAll();
            if (records == null || records.Count == 0) { Console.WriteLine("No recorded setup transactions."); return; }
            foreach (var record in records) Console.WriteLine(record.Id + " " + record.Stage + " revision=" + record.Revision + " blocks-update=" + record.BlocksMutation);
        }
    }
}
