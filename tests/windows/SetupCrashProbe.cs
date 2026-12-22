// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Standalone net48 test adapter; never shipped. Terminates only its own child.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using Microsoft.Win32;

internal static class SetupCrashProbe
{
    private const BindingFlags All = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static | BindingFlags.Instance;
    private static object Call(Type type, object target, string name, params object[] args) { return type.GetMethod(name, All).Invoke(target, args); }
    private static object Get(object value, string name) { return value.GetType().GetProperty(name, All).GetValue(value, null); }
    private static void Require(bool yes, string message) { if (!yes) throw new Exception(message); }
    private static string Quote(string value) { Require(!value.Contains("\""), "Invalid test argument"); return "\"" + value + "\""; }
    private static string Hash(string file)
    { using (var h = SHA256.Create()) using (var input = File.OpenRead(file)) return BitConverter.ToString(h.ComputeHash(input)).Replace("-", "").ToLowerInvariant(); }

    private static void Install(Assembly setup, string source, string target, string uninstaller, string version)
    {
        using (var mutex = new Mutex(false, @"Global\AiMoOutput.Installation"))
        {
            bool acquired;
            try { acquired = mutex.WaitOne(0); } catch (AbandonedMutexException) { acquired = true; }
            Require(acquired, "Another installer owns test environment");
            try { Call(setup.GetType("AiMo.Setup.Transaction", true), null, "Install", source, target, uninstaller, version); }
            finally { mutex.ReleaseMutex(); }
        }
    }

    private static void Remove(Assembly setup, string target)
    {
        using (var mutex = new Mutex(false, @"Global\AiMoOutput.Installation"))
        {
            bool acquired; try { acquired = mutex.WaitOne(0); } catch (AbandonedMutexException) { acquired = true; }
            Require(acquired, "Another installer owns test environment");
            try { Call(setup.GetType("AiMo.Setup.UninstallTransaction", true), null, "Run", target); }
            finally { mutex.ReleaseMutex(); }
        }
    }

    private static Dictionary<string, string> Metadata()
    {
        var result = new Dictionary<string, string>();
        using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
        {
            using (var key = machine.OpenSubKey(@"Software\AiMoOutput")) result["InstallDir"] = key == null ? null : (string)key.GetValue("InstallDir");
            using (var key = machine.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\AiMoOutput"))
                foreach (string name in new[] { "DisplayName", "DisplayVersion", "UninstallString", "DisplayIcon" })
                    result[name] = key == null ? null : (string)key.GetValue(name);
        }
        return result;
    }

    private static int Maintenance(Assembly setup, string command, string id)
    {
        using (var child = Process.Start(new ProcessStartInfo(setup.Location, command + " " + id)
        { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true }))
        {
            var output = new StringBuilder();
            DataReceivedEventHandler read = (_, e) => { if (e.Data != null) lock (output) output.AppendLine(e.Data); };
            child.OutputDataReceived += read; child.ErrorDataReceived += read;
            child.BeginOutputReadLine(); child.BeginErrorReadLine();
            if (!child.WaitForExit(30000)) { child.Kill(); child.WaitForExit(); throw new Exception("Owned maintenance child timed out"); }
            child.WaitForExit();
            if (child.ExitCode != 0) Console.Write(output.ToString());
            return child.ExitCode;
        }
    }

    private static void RunCase(Assembly setup, object store, string root, string source1, string source2, string uninstaller, string point, bool fresh, int number)
    {
        string target = Path.Combine(root, "case-" + number, "AiMoOutput"); Directory.CreateDirectory(Path.GetDirectoryName(target));
        if (!fresh) Install(setup, source1, target, uninstaller, "2026.9.15.1");
        var before = Metadata();
        string oldDigest = fresh ? null : (string)Call(setup.GetType("AiMo.Setup.Files", true), null, "TreeDigest", target);
        string token = Guid.NewGuid().ToString("N");
        var start = new ProcessStartInfo(Assembly.GetExecutingAssembly().Location,
            "child " + Quote(source2) + " " + Quote(target) + " " + Quote(uninstaller))
        { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
        start.EnvironmentVariables["AIMO_SETUP_FAULT_POINT"] = point;
        start.EnvironmentVariables["AIMO_SETUP_FAULT_TOKEN"] = token;
        int killedPid;
        using (var child = Process.Start(start))
        {
            killedPid = child.Id;
            var output = new StringBuilder();
            DataReceivedEventHandler collect = (_, e) => { if (e.Data != null) lock (output) output.AppendLine(e.Data); };
            child.OutputDataReceived += collect; child.ErrorDataReceived += collect;
            child.BeginOutputReadLine(); child.BeginErrorReadLine();
            string marker = Path.Combine(@"C:\AiMoResults", "fault-" + token + "-" + child.Id + ".ready");
            var timer = Stopwatch.StartNew();
            while (!File.Exists(marker) && !child.HasExited && timer.ElapsedMilliseconds < 30000) Thread.Sleep(20);
            bool atPoint = File.Exists(marker) && File.ReadAllText(marker) == point && !child.HasExited;
            if (!atPoint)
            {
                if (!child.HasExited) child.Kill(); child.WaitForExit();
                throw new Exception("Checkpoint not reached: " + point + "\n" + output);
            }
            child.Kill(); Require(child.WaitForExit(10000), "Owned fault child did not exit"); child.WaitForExit();
            Require(child.ExitCode != 0, "Fault child exited normally instead of being terminated");
        }
        object record = null;
        foreach (object r in (System.Collections.IEnumerable)Call(store.GetType(), store, "ReadAll"))
            if ((string)Get(r, "Destination") == target && (string)Get(r, "Version") == "2026.9.15.2")
            { Require(record == null, "Duplicate fault transaction"); record = r; }
        Require(record != null, "Killed child left no real transaction");
        string id = (string)Get(record, "Id"), stage = (string)Get(record, "Stage");
        bool committed = point == "committed" || point.StartsWith("cleanup-", StringComparison.Ordinal);
        if (committed)
        {
            Require(stage == "committed" || stage == "cleanup-pending", "Wrong postcommit crash stage");
            Require(Maintenance(setup, "recover", id) != 0, "Committed crash was rolled back");
            Require(Maintenance(setup, "cleanup", id) == 0, "Cleanup after process death failed");
            Require(Maintenance(setup, "cleanup", id) == 0, "Repeated cleanup failed");
            Require(File.ReadAllText(Path.Combine(target, "AiMo.Launcher.exe")) == "crash-fixture-v2", "Committed version was lost");
            Require(!Directory.Exists((string)Get(record, "Backup")), "Old backup survived committed cleanup");
        }
        else
        {
            Require(Maintenance(setup, "recover", id) == 0, "Recovery after process death failed");
            Require(Maintenance(setup, "recover", id) == 0, "Repeated process-death recovery failed");
            if (fresh) Require(!Directory.Exists(target), "Fresh failed install still active");
            else Require((string)Call(setup.GetType("AiMo.Setup.Files", true), null, "TreeDigest", target) == oldDigest, "Old tree was not restored exactly");
            var after = Metadata(); foreach (var pair in before) Require(after[pair.Key] == pair.Value, "Registry preimage changed: " + pair.Key);
        }
        record = Call(store.GetType(), store, "Read", id);
        Require((string)Get(record, "Stage") == (committed ? "done" : "rolled-back"), "Wrong durable terminal state");
        Console.WriteLine("crash-case passed point=" + point + " fresh=" + fresh + " killed-pid=" + killedPid + " transaction=" + id + " observed-stage=" + stage);
    }

    public static int Main(string[] args)
    {
        if (Environment.UserName != "WDAGUtilityAccount" || !Assembly.GetExecutingAssembly().Location.StartsWith(@"C:\AiMoInput\helper\", StringComparison.OrdinalIgnoreCase)) return 20;
        try
        {
            bool removeChild = args.Length == 2 && args[0] == "remove-child";
            bool child = (args.Length == 4 && args[0] == "child") || removeChild;
            var setup = Assembly.LoadFrom(child ? @"C:\AiMoInput\faulthelper\AiMo.Setup.exe" : @"C:\AiMoInput\helper\AiMo.Setup.exe");
            if (removeChild) { Remove(setup, args[1]); return 0; }
            if (child) { Install(setup, args[1], args[2], args[3], "2026.9.15.2"); return 0; }
            Require(args.Length == 0, "Unknown crash probe arguments");
            object store = Call(setup.GetType("AiMo.Setup.JournalStorage", true), null, "Open", true);
            string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "AiMoCrashLab-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(root);
            string[] sources = { Path.Combine(root, "source1"), Path.Combine(root, "source2") };
            for (int i = 0; i < 2; i++)
            {
                Directory.CreateDirectory(Path.Combine(sources[i], "lib", "nested"));
                string main = Path.Combine(sources[i], "AiMo.Launcher.exe"), extra = Path.Combine(sources[i], "lib", "nested", "check.txt");
                File.WriteAllText(main, "crash-fixture-v" + (i + 1)); File.WriteAllText(extra, "extra-v" + (i + 1));
                File.WriteAllText(Path.Combine(sources[i], "SHA256SUMS"), Hash(main) + "  AiMo.Launcher.exe\n" + Hash(extra) + "  lib/nested/check.txt\n");
            }
            string uninstaller = Path.Combine(root, "fixture-uninstaller.exe"); File.WriteAllText(uninstaller, "test-only-not-executable");
            string userState = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".aimo", "connector");
            Directory.CreateDirectory(userState);
            string pairing = Path.Combine(userState, "setup-fixture-pairing.json"), journal = Path.Combine(userState, "setup-fixture-journal.log");
            Require(!File.Exists(pairing) && !File.Exists(journal), "Fixture user data already exists");
            File.WriteAllText(pairing, "fixture-not-a-credential"); File.WriteAllText(journal, "fixture-history");
            string pairingHash = Hash(pairing), journalHash = Hash(journal);
            var points = new List<string> { "journal-created", "staging-intent", "staging-created-before-ack", "prepared", "old-move-intent", "old-moved-before-ack", "old-moved", "new-move-intent", "new-moved-before-ack", "new-active" };
            foreach (string name in new[] { "InstallDir", "DisplayName", "DisplayVersion", "UninstallString", "DisplayIcon" })
            { points.Add("registry-intent:" + name); points.Add("registry-written:" + name); }
            points.AddRange(new[] { "verified", "committed", "cleanup-inventory", "cleanup-deleted:AiMo.Launcher.exe", "cleanup-root-deleted" });
            int number = 0;
            foreach (string point in points) RunCase(setup, store, root, sources[0], sources[1], uninstaller, point, false, ++number);
            foreach (string point in new[] { "staging-created-before-ack", "new-moved-before-ack", "registry-written:DisplayVersion" })
                RunCase(setup, store, root, sources[0], sources[1], uninstaller, point, true, ++number);
            var removalPoints = new List<string> { "uninstall-journal-created", "uninstall-move-intent", "uninstall-moved-before-ack" };
            foreach (string name in new[] { "DisplayName", "DisplayVersion", "DisplayIcon", "UninstallString", "InstallDir" })
            { removalPoints.Add("uninstall-registry-intent:" + name); removalPoints.Add("uninstall-registry-removed:" + name); }
            removalPoints.AddRange(new[] { "uninstall-verified", "uninstall-committed", "uninstall-cleanup-inventory", "uninstall-cleanup-deleted:AiMo.Launcher.exe", "uninstall-cleanup-root-deleted" });
            foreach (string point in removalPoints) RunRemovalCase(setup, store, root, sources[0], uninstaller, point, ++number);
            string finalTarget = Path.Combine(root, "success", "AiMoOutput"); Directory.CreateDirectory(Path.GetDirectoryName(finalTarget));
            string foreignShortcut = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonPrograms), "AiMo", "AiMo.lnk");
            Require(!File.Exists(foreignShortcut), "Unexpected shortcut in fixture"); Directory.CreateDirectory(Path.GetDirectoryName(foreignShortcut));
            File.WriteAllText(foreignShortcut, "foreign-fixture-shortcut");
            Install(setup, sources[0], finalTarget, uninstaller, "2026.9.15.1");
            Require(Maintenance(setup, "uninstall", Quote(finalTarget)) == 0 && !Directory.Exists(finalTarget), "Normal uninstall did not remove the program");
            Require(Maintenance(setup, "uninstall", Quote(finalTarget)) == 0, "Repeated uninstall failed");
            using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            using (var key = machine.CreateSubKey(@"Software\AiMoOutput"))
            {
                key.SetValue("InstallDir", finalTarget); key.Flush();
                Require(Maintenance(setup, "uninstall", Quote(finalTarget)) == 11, "Missing files with live registration were reported as complete");
                Require((string)key.GetValue("InstallDir") == finalTarget, "Unproven registration was removed");
                key.DeleteValue("InstallDir"); key.Flush(); // remove only this test's injected value
            }
            Require(File.ReadAllText(foreignShortcut) == "foreign-fixture-shortcut", "Uninstall deleted unowned public shortcut");
            Require(Hash(pairing) == pairingHash && Hash(journal) == journalHash, "Install/uninstall changed private user state");
            Console.WriteLine("native-uninstall-normal-repeat-and-private-state passed");
            Console.WriteLine("native-real-process-termination-matrix passed cases=" + number);
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }

    private static void RunRemovalCase(Assembly setup, object store, string root, string source, string uninstaller, string point, int number)
    {
        string target = Path.Combine(root, "case-" + number, "AiMoOutput"); Directory.CreateDirectory(Path.GetDirectoryName(target));
        Install(setup, source, target, uninstaller, "2026.9.15.1");
        var before = Metadata();
        string oldDigest = (string)Call(setup.GetType("AiMo.Setup.Files", true), null, "TreeDigest", target);
        string token = Guid.NewGuid().ToString("N");
        var start = new ProcessStartInfo(Assembly.GetExecutingAssembly().Location, "remove-child " + Quote(target))
        { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
        start.EnvironmentVariables["AIMO_SETUP_FAULT_POINT"] = point; start.EnvironmentVariables["AIMO_SETUP_FAULT_TOKEN"] = token;
        int killedPid;
        using (var child = Process.Start(start))
        {
            killedPid = child.Id; var output = new StringBuilder();
            DataReceivedEventHandler collect = (_, e) => { if (e.Data != null) lock (output) output.AppendLine(e.Data); };
            child.OutputDataReceived += collect; child.ErrorDataReceived += collect; child.BeginOutputReadLine(); child.BeginErrorReadLine();
            string marker = Path.Combine(@"C:\AiMoResults", "fault-" + token + "-" + child.Id + ".ready"); var timer = Stopwatch.StartNew();
            while (!File.Exists(marker) && !child.HasExited && timer.ElapsedMilliseconds < 30000) Thread.Sleep(20);
            bool reached = File.Exists(marker) && File.ReadAllText(marker) == point && !child.HasExited;
            if (reached) Require(Maintenance(setup, "uninstall", Quote(target)) == 2, "Concurrent uninstall escaped the shared lock");
            if (!child.HasExited) child.Kill(); Require(child.WaitForExit(10000), "Owned uninstall child did not exit"); child.WaitForExit();
            Require(reached && child.ExitCode != 0, "Uninstall checkpoint not reached: " + point + "\n" + output);
        }
        object record = null;
        foreach (object r in (System.Collections.IEnumerable)Call(store.GetType(), store, "ReadAll"))
            if ((string)Get(r, "Destination") == target && (string)Get(r, "Operation") == "uninstall")
            { Require(record == null, "Duplicate removal transaction"); record = r; }
        Require(record != null, "Killed uninstall left no journal"); string id = (string)Get(record, "Id"), stage = (string)Get(record, "Stage");
        bool committed = point == "uninstall-committed" || point.StartsWith("uninstall-cleanup", StringComparison.Ordinal);
        if (committed)
        {
            Require(Maintenance(setup, "recover", id) != 0, "Committed removal was rolled back");
            Require(Maintenance(setup, "cleanup", id) == 0 && Maintenance(setup, "cleanup", id) == 0, "Removal cleanup failed");
            Require(!Directory.Exists(target) && !Directory.Exists((string)Get(record, "Backup")), "Committed uninstall left program material");
            foreach (var value in Metadata().Values) Require(value == null, "Owned registration remains after removal");
        }
        else
        {
            Require(Maintenance(setup, "recover", id) == 0 && Maintenance(setup, "recover", id) == 0, "Uninstall crash recovery failed");
            Require((string)Call(setup.GetType("AiMo.Setup.Files", true), null, "TreeDigest", target) == oldDigest, "Uninstall recovery lost old program bytes");
            var after = Metadata(); foreach (var pair in before) Require(after[pair.Key] == pair.Value, "Uninstall recovery changed registry preimage");
        }
        record = Call(store.GetType(), store, "Read", id);
        Require((string)Get(record, "Stage") == (committed ? "done" : "rolled-back"), "Uninstall terminal state not persisted");
        Console.WriteLine("uninstall-crash-case passed point=" + point + " killed-pid=" + killedPid + " transaction=" + id + " observed-stage=" + stage);
    }
}
