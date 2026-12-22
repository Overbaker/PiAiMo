// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Diagnostics;
using Microsoft.Win32;

namespace AiMo.Launcher
{
    [SupportedOSPlatform("windows")]
    internal sealed class DiagnosticsCollector
    {
        const long BundleLimit = 50 * 1024 * 1024;
        const long FileLimit = 10 * 1024 * 1024;
        const string PluginId = "38d7b5db-b410-4490-b7b3-6bd7c21dfd0a";
        static readonly UTF8Encoding Utf8 = new(false);
        readonly ConnectorSupervisor? connector;
        readonly RouterSupervisor? router;
        readonly LauncherLog log;
        readonly SemaphoreSlim collecting = new(1, 1);

        public DiagnosticsCollector(ConnectorSupervisor? connector, RouterSupervisor? router, LauncherLog log)
        { this.connector = connector; this.router = router; this.log = log; }

        public async Task<string> CollectAsync(CancellationToken cancellationToken)
        {
            await collecting.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                var manifest = new DiagnosticsManifest();
                bool fragmentAvailable = false;
                if (connector == null) Unavailable(manifest, "Connector diagnostics", "connector_not_running");
                else
                {
                    fragmentAvailable = await connector.CollectDiagnosticsAsync(cancellationToken).ConfigureAwait(false);
                    if (!fragmentAvailable) Unavailable(manifest, "Connector diagnostics",
                        connector.DiagnosticsUnavailableReason ?? "connector_request_failed");
                }
                return await Task.Run(() => Collect(manifest, fragmentAvailable, cancellationToken), cancellationToken).ConfigureAwait(false);
            }
            finally { collecting.Release(); }
        }

        string Collect(DiagnosticsManifest manifest, bool fragmentAvailable, CancellationToken cancellationToken)
        {
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            var candidates = new List<CandidateFile>();
            var paths = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var generated = new Dictionary<string, string>(StringComparer.Ordinal);
            Gather(new DiagnosticsSource("Launcher logs", log.Directory, "launcher.log*", true), "logs", null);
            Gather(new DiagnosticsSource("Connector logs", log.Directory, "connector.log*", true), "logs", null);
            if (fragmentAvailable)
                Gather(new DiagnosticsSource("Connector diagnostics", log.Directory, "connector-diagnostics.json", true), "connector", null);
            foreach (var source in DiagnosticsSources.Rhino)
                Gather(source, "rhino", DateTime.UtcNow - DiagnosticsSources.Window);

            AddGenerated("system-info.txt", SystemInformation(manifest, cancellationToken));
            try { AddGenerated("application-errors.txt", ApplicationErrors(cancellationToken)); }
            catch (OperationCanceledException) { throw; }
            catch (Exception error) { Unavailable(manifest, "Application event log", error.GetType().Name); }

            // Reserve space for the manifest and ZIP directory in the total bundle bound.
            var plan = DiagnosticsBundlePlan.Create(candidates, new DiagnosticsBudget(BundleLimit - 1024 * 1024, FileLimit));
            string output = OutputPath();
            bool created = false;
            try
            {
                using (var stream = new FileStream(output, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    created = true;
                    using var archive = new ZipArchive(stream, ZipArchiveMode.Create);
                    long written = 0;
                    var usedNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    foreach (var entry in plan)
                    {
                        cancellationToken.ThrowIfCancellationRequested();
                        string path = DiagnosticsRedactor.Redact(entry.Path, home, out int pathRedactions);
                        string archiveName = UniqueName(DiagnosticsRedactor.Redact(entry.ArchiveName, home, out int nameRedactions), usedNames);
                        var record = new DiagnosticsManifestFile
                        {
                            Path = path, ArchiveName = archiveName, Size = entry.File.Size,
                            LastWriteTimeUtc = entry.File.LastWriteTimeUtc, Action = entry.Action,
                            Truncated = entry.Action == DiagnosticsAction.Truncate, Redactions = pathRedactions + nameRedactions,
                        };
                        manifest.Files.Add(record);
                        if (entry.Action is DiagnosticsAction.ListOnly or DiagnosticsAction.SkippedBudget) continue;
                        string text;
                        try
                        {
                            text = generated.TryGetValue(entry.Path, out var content) ? content : ReadTail(entry, cancellationToken);
                        }
                        catch (OperationCanceledException) { throw; }
                        catch (Exception error) when (error is IOException or UnauthorizedAccessException or System.Security.SecurityException or ArgumentException)
                        { Unavailable(manifest, entry.File.Source, error.GetType().Name); continue; }
                        text = DiagnosticsRedactor.Redact(text, home, out int redactions);
                        record.Redactions += redactions;
                        byte[] bytes = Utf8.GetBytes(text);
                        // Redaction markers can grow text, so recheck the encoded size.
                        if (bytes.LongLength > FileLimit)
                        {
                            text = TailText(text, FileLimit);
                            bytes = Utf8.GetBytes(text);
                            record.Truncated = true;
                            record.Action = DiagnosticsAction.Truncate;
                        }
                        if (bytes.LongLength > BundleLimit - 1024 * 1024 - written)
                        { record.Action = DiagnosticsAction.SkippedBudget; continue; }
                        WriteEntry(archive, archiveName, bytes);
                        record.IncludedBytes = bytes.LongLength;
                        written += bytes.LongLength;
                    }
                    string json = DiagnosticsRedactor.Redact(manifest.ToJson(), home);
                    byte[] manifestBytes = Utf8.GetBytes(json);
                    if (manifestBytes.LongLength > 1024 * 1024 - 65536) throw new IOException("Diagnostics manifest exceeds its size budget.");
                    WriteEntry(archive, "manifest.json", manifestBytes);
                }
                cancellationToken.ThrowIfCancellationRequested();
                if (new FileInfo(output).Length > BundleLimit) throw new IOException("Diagnostics bundle exceeds its size budget.");
                log.Write("diagnostics", "Collected local diagnostics: " + output);
                return output;
            }
            catch
            {
                if (created)
                    try { File.Delete(output); } catch (Exception) { }
                throw;
            }

            void AddGenerated(string name, string text)
            {
                generated[name] = text;
                candidates.Add(new CandidateFile(name, name, Utf8.GetByteCount(text), DateTime.UtcNow, source: name));
            }

            void Gather(DiagnosticsSource source, string prefix, DateTime? cutoff)
            {
                cancellationToken.ThrowIfCancellationRequested();
                string directory = Environment.ExpandEnvironmentVariables(source.PathTemplate);
                if (directory.Contains('%') || !Directory.Exists(directory))
                { Unavailable(manifest, source.Name, "directory_missing"); return; }
                int count = 0;
                var pending = new Stack<string>();
                if (source.DirectoryGlob == null) pending.Push(directory);
                else
                {
                    try
                    {
                        foreach (string child in Directory.GetDirectories(directory, source.DirectoryGlob)) pending.Push(child);
                    }
                    catch (Exception error) when (IsSourceError(error))
                    { Unavailable(manifest, source.Name, error.GetType().Name); return; }
                }
                while (pending.Count != 0)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    string current = pending.Pop();
                    try
                    {
                        if ((File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0) continue;
                        foreach (string file in Directory.GetFiles(current, source.Glob))
                        {
                            cancellationToken.ThrowIfCancellationRequested();
                            try
                            {
                                var info = new FileInfo(file);
                                if ((info.Attributes & FileAttributes.ReparsePoint) != 0 || cutoff.HasValue && info.LastWriteTimeUtc < cutoff.Value) continue;
                                count++;
                                if (!paths.Add(info.FullName)) continue;
                                // "." keeps the index outside any token-shaped run, so redacting the name cannot erase it.
                                string name = prefix + "/" + candidates.Count.ToString("D6", CultureInfo.InvariantCulture) + "." + info.Name;
                                candidates.Add(new CandidateFile(info.FullName, name, info.Length, info.LastWriteTimeUtc, source.Include, source.Name));
                            }
                            catch (Exception error) when (IsSourceError(error)) { Unavailable(manifest, source.Name, error.GetType().Name); }
                        }
                        if (source.Recursive)
                            foreach (string child in Directory.GetDirectories(current)) pending.Push(child);
                    }
                    catch (Exception error) when (IsSourceError(error)) { Unavailable(manifest, source.Name, error.GetType().Name); }
                }
                if (count == 0) Unavailable(manifest, source.Name, "no_recent_matching_files");
            }
        }

        static bool IsSourceError(Exception error) => error is IOException or UnauthorizedAccessException or System.Security.SecurityException or ArgumentException;

        static void Unavailable(DiagnosticsManifest manifest, string source, string reason) =>
            manifest.UnavailableSources.Add(new DiagnosticsUnavailableSource(source, reason));

        static string ReadTail(DiagnosticsPlanEntry entry, CancellationToken cancellationToken)
        {
            using var stream = new FileStream(entry.Path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            byte[] header = new byte[4];
            int headerLength = stream.Read(header, 0, header.Length);
            Encoding encoding = Utf8;
            int alignment = 1;
            if (headerLength >= 4 && header[0] == 0xff && header[1] == 0xfe && header[2] == 0 && header[3] == 0)
            { encoding = Encoding.UTF32; alignment = 4; }
            else if (headerLength >= 4 && header[0] == 0 && header[1] == 0 && header[2] == 0xfe && header[3] == 0xff)
            { encoding = new UTF32Encoding(true, true); alignment = 4; }
            else if (headerLength >= 2 && header[0] == 0xff && header[1] == 0xfe)
            { encoding = Encoding.Unicode; alignment = 2; }
            else if (headerLength >= 2 && header[0] == 0xfe && header[1] == 0xff)
            { encoding = Encoding.BigEndianUnicode; alignment = 2; }
            else if (headerLength >= 4 && header[0] != 0 && header[1] == 0 && header[2] != 0 && header[3] == 0)
            { encoding = Encoding.Unicode; alignment = 2; }
            else if (headerLength >= 4 && header[0] == 0 && header[1] != 0 && header[2] == 0 && header[3] != 0)
            { encoding = Encoding.BigEndianUnicode; alignment = 2; }
            long length = Math.Min(stream.Length, entry.File.Size);
            int bytesToRead = checked((int)Math.Min(length, entry.Bytes));
            long offset = length - bytesToRead;
            if (offset % alignment != 0)
            {
                int skip = alignment - (int)(offset % alignment);
                offset += skip;
                bytesToRead = Math.Max(0, bytesToRead - skip);
            }
            stream.Seek(offset, SeekOrigin.Begin);
            byte[] bytes = new byte[bytesToRead];
            int read = 0;
            while (read < bytes.Length)
            {
                cancellationToken.ThrowIfCancellationRequested();
                int next = stream.Read(bytes, read, bytes.Length - read);
                if (next == 0) break;
                read += next;
            }
            using var memory = new MemoryStream(bytes, 0, read);
            using var reader = new StreamReader(memory, encoding, true);
            // A partial line could start halfway through a secret value.
            if (offset > 0) reader.ReadLine();
            return reader.ReadToEnd();
        }

        static string TailText(string text, long limit)
        {
            int start = Math.Max(0, text.Length - (int)(limit / 3));
            if (start > 0 && char.IsLowSurrogate(text[start])) start++;
            return text.Substring(start);
        }

        static string UniqueName(string name, HashSet<string> used)
        {
            string unique = name;
            for (int index = 2; !used.Add(unique); index++)
                unique = Path.ChangeExtension(name, null) + "-" + index.ToString(CultureInfo.InvariantCulture) + Path.GetExtension(name);
            return unique;
        }

        static void WriteEntry(ZipArchive archive, string name, byte[] bytes)
        {
            using var stream = archive.CreateEntry(name, CompressionLevel.Optimal).Open();
            stream.Write(bytes, 0, bytes.Length);
        }

        static string OutputPath()
        {
            string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
            if (!Directory.Exists(folder)) folder = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            if (string.IsNullOrEmpty(folder) || !Directory.Exists(folder)) throw new DirectoryNotFoundException("Downloads and Desktop are unavailable.");
            DateTime timestamp = DateTime.Now;
            string path;
            do
            {
                path = Path.Combine(folder, "AiMo-diagnostics-" + timestamp.ToString("yyyyMMdd-HHmmss", CultureInfo.InvariantCulture) + ".zip");
                timestamp = timestamp.AddSeconds(1);
            } while (File.Exists(path));
            return path;
        }

        string SystemInformation(DiagnosticsManifest manifest, CancellationToken cancellationToken)
        {
            var text = new StringBuilder();
            text.AppendLine("OS: " + Environment.OSVersion);
            text.AppendLine("Runtime: " + RuntimeInformation.FrameworkDescription);
            text.AppendLine("AiMo Launcher: " + typeof(DiagnosticsCollector).Assembly.GetName().Version);
            if (router == null) text.AppendLine("Router: not running");
            else
            {
                var snapshot = router.Snapshot;
                text.AppendLine("Router phase: " + snapshot.Phase);
                text.AppendLine("Router child PID: " + snapshot.ChildProcessId);
                text.AppendLine("Router failure code: " + snapshot.FailureCode);
                text.AppendLine("Router exit code: " + snapshot.ExitCode);
            }
            if (connector == null) text.AppendLine("Connector: not running");
            else
            {
                var snapshot = connector.Snapshot;
                text.AppendLine("Connector phase: " + snapshot.Phase);
                text.AppendLine("Connector device ID: " + snapshot.DeviceId);
                text.AppendLine("Connector active executions: " + snapshot.ActiveExecutions);
                text.AppendLine("Connector failure code: " + snapshot.ErrorCode);
            }
            foreach (string version in new[] { "7.0", "8.0" })
                foreach (var hive in new[] { RegistryHive.LocalMachine, RegistryHive.CurrentUser })
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    try
                    {
                        using var root = RegistryKey.OpenBaseKey(hive, RegistryView.Registry64);
                        string path = @"Software\McNeel\Rhinoceros\" + version;
                        using var key = root.OpenSubKey(path);
                        text.AppendLine("Rhino " + version + " " + hive + ": " + (key == null ? "not found" : "registered"));
                        using var install = root.OpenSubKey(path + @"\Install");
                        text.AppendLine("Rhino " + version + " install path: " + (install?.GetValue("Path") as string ?? "not found"));
                        if (AppendRegistrations(root, path, 4, text, cancellationToken) == 0)
                            text.AppendLine("AiMo plugin registration in Rhino " + version + " " + hive + ": not found");
                    }
                    catch (Exception error) when (IsSourceError(error))
                    { Unavailable(manifest, "Rhino " + version + " " + hive + " registry", error.GetType().Name); }
                }
            string buildRecord = Path.Combine(AppContext.BaseDirectory, "BUILD-RECORD.md");
            try
            {
                if (File.Exists(buildRecord))
                {
                    var file = new FileInfo(buildRecord);
                    var candidate = new CandidateFile(buildRecord, "BUILD-RECORD.md", file.Length, file.LastWriteTimeUtc);
                    var entry = DiagnosticsBundlePlan.Create(new[] { candidate }, new DiagnosticsBudget(FileLimit, FileLimit))[0];
                    text.AppendLine("BUILD-RECORD:").AppendLine(ReadTail(entry, cancellationToken));
                }
                else Unavailable(manifest, "BUILD-RECORD.md", "file_missing");
            }
            catch (Exception error) when (IsSourceError(error)) { Unavailable(manifest, "BUILD-RECORD.md", error.GetType().Name); }
            return text.ToString();
        }

        static int AppendRegistrations(RegistryKey root, string path, int depth, StringBuilder text, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            using var key = root.OpenSubKey(path);
            if (key == null) return 0;
            int found = 0;
            foreach (string name in key.GetSubKeyNames())
            {
                string child = path + "\\" + name;
                if (string.Equals(name.Trim('{', '}'), PluginId, StringComparison.OrdinalIgnoreCase))
                {
                    found++;
                    using var plugin = root.OpenSubKey(child);
                    text.AppendLine("AiMo plugin registration: " + child + " FileName=" + plugin?.GetValue("FileName"));
                    if (plugin != null)
                        foreach (string inner in plugin.GetSubKeyNames())
                        {
                            using var registration = plugin.OpenSubKey(inner);
                            text.AppendLine("AiMo plugin registration: " + child + "\\" + inner + " FileName=" + registration?.GetValue("FileName"));
                        }
                }
                else if (depth > 1) found += AppendRegistrations(root, child, depth - 1, text, cancellationToken);
            }
            return found;
        }

        static string ApplicationErrors(CancellationToken cancellationToken)
        {
            DateTime cutoff = DateTime.Now.AddDays(-7);
            var text = new StringBuilder();
            using var events = new EventLog("Application", ".");
            int count = 0;
            for (int i = events.Entries.Count - 1; i >= 0 && count < 200; i--)
            {
                cancellationToken.ThrowIfCancellationRequested();
                using var entry = events.Entries[i];
                if (entry.TimeGenerated < cutoff) break;
                if (entry.EntryType != EventLogEntryType.Error) continue;
                if (entry.Source is not ("Application Error" or ".NET Runtime" or "Windows Error Reporting")) continue;
                string message = entry.Message;
                string searchable = entry.Source + " " + message;
                if (!System.Text.RegularExpressions.Regex.IsMatch(searchable,
                    @"\b(?:Rhino\.exe|AiMo\.[A-Za-z0-9_.-]+\.exe|node\.exe)\b",
                    System.Text.RegularExpressions.RegexOptions.IgnoreCase | System.Text.RegularExpressions.RegexOptions.CultureInvariant)) continue;
                text.AppendLine(entry.TimeGenerated.ToUniversalTime().ToString("O", CultureInfo.InvariantCulture) + " [" + entry.Source + "] " + entry.InstanceId);
                text.AppendLine(message.Length > 32768 ? message.Substring(0, 32768) : message);
                count++;
            }
            if (count == 0) text.AppendLine("No matching Error entries in the last 7 days.");
            return text.ToString();
        }
    }
}
