// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Compile as net48/x64. Test-only native Windows ACL acceptance; never shipped.
using System;
using System.IO;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;

internal static class SetupOwnerMigrationProbe
{
    private const BindingFlags All = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static;
    private static object Call(Type type, string name, params object[] args)
    { return type.GetMethod(name, All).Invoke(null, args); }
    private static void Require(bool value, string message) { if (!value) throw new Exception(message); }
    private static string Hash(string path)
    {
        using (var sha = SHA256.Create()) using (var file = File.OpenRead(path))
            return BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
    }
    private static void LegacyOwner(string path, SecurityIdentifier owner)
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
    private static string Fixture(Type files, string root)
    {
        Directory.CreateDirectory(root);
        string launcher = Path.Combine(root, "AiMo.Launcher.exe");
        File.WriteAllText(launcher, "legacy-owner-fixture");
        File.WriteAllText(Path.Combine(root, "SHA256SUMS"), Hash(launcher) + "  AiMo.Launcher.exe\n");
        Call(files, "ProtectAndUnblock", root);
        var owner = WindowsIdentity.GetCurrent().User;
        LegacyOwner(root, owner); LegacyOwner(launcher, owner); LegacyOwner(Path.Combine(root, "SHA256SUMS"), owner);
        return launcher;
    }
    public static int Main(string[] args)
    {
        try
        {
            Require(args.Length == 1, "Scratch root required");
            string scratch = Path.GetFullPath(args[0]).TrimEnd('\\');
            Require(string.Equals(scratch, @"D:\Skills\aimo-owner-20260917\scratch", StringComparison.OrdinalIgnoreCase), "Unexpected scratch root");
            Require(!Directory.Exists(scratch), "Scratch already exists");
            string own = Assembly.GetExecutingAssembly().Location;
            Require(own.StartsWith(@"D:\Skills\aimo-owner-20260917\input\helper\", StringComparison.OrdinalIgnoreCase), "Unexpected probe location");
            Assembly setup = Assembly.LoadFrom(Path.Combine(Path.GetDirectoryName(own), "AiMo.Setup.exe"));
            Type files = setup.GetType("AiMo.Setup.Files", true);
            string root = Path.Combine(scratch, "AiMoOutput"), launcher = Fixture(files, root);
            string sid = WindowsIdentity.GetCurrent().User.Value;
            try { Call(files, "AuditInstalled", root); }
            catch (TargetInvocationException error)
            {
                Require(error.InnerException is IOException && error.InnerException.Message.Contains(root) && error.InnerException.Message.Contains(sid),
                    "Strict audit did not report legacy owner path/SID");
                Console.WriteLine("native-owner-path-diagnostic passed");
                goto rejected;
            }
            throw new Exception("Strict final audit accepted legacy owner");
        rejected:
            string digest = (string)Call(files, "AuditUpgradeSource", root);
            Call(files, "PrepareLegacyRollback", root, digest);
            Call(files, "AuditInstalled", root);
            Console.WriteLine("native-legacy-owner-normalization passed");

            LegacyOwner(root, WindowsIdentity.GetCurrent().User);
            LegacyOwner(launcher, WindowsIdentity.GetCurrent().User);
            digest = (string)Call(files, "AuditUpgradeSource", root);
            File.WriteAllText(launcher, "tampered-after-audit");
            try { Call(files, "PrepareLegacyRollback", root, digest); }
            catch (TargetInvocationException error)
            {
                Require(error.InnerException is IOException && error.InnerException.Message.Contains("bytes changed before"), "Tamper returned wrong failure");
                Console.WriteLine("native-post-audit-tamper-refused passed");
                Directory.Delete(scratch, true);
                return 0;
            }
            throw new Exception("Post-audit tamper was accepted");
        }
        catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }
}
