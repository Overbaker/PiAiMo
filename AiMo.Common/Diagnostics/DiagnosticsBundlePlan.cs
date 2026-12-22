// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Common.Diagnostics
{
    internal sealed class CandidateFile
    {
        public CandidateFile(string path, string archiveName, long size, DateTime lastWriteTimeUtc, bool include = true, string? source = null)
        { Path = path; ArchiveName = archiveName; Size = size; LastWriteTimeUtc = lastWriteTimeUtc; Include = include; Source = source ?? path; }
        public string Path { get; }
        public string ArchiveName { get; }
        public long Size { get; }
        public DateTime LastWriteTimeUtc { get; }
        public bool Include { get; }
        public string Source { get; }
    }

    internal sealed class DiagnosticsBudget
    {
        public DiagnosticsBudget(long totalBytes = 50 * 1024 * 1024, long fileBytes = 10 * 1024 * 1024)
        {
            if (totalBytes < 0) throw new ArgumentOutOfRangeException(nameof(totalBytes));
            if (fileBytes <= 0) throw new ArgumentOutOfRangeException(nameof(fileBytes));
            TotalBytes = totalBytes; FileBytes = fileBytes;
        }
        public long TotalBytes { get; }
        public long FileBytes { get; }
    }

    internal enum DiagnosticsAction { Include, Truncate, ListOnly, SkippedBudget }

    internal sealed class DiagnosticsPlanEntry
    {
        internal DiagnosticsPlanEntry(CandidateFile file, DiagnosticsAction action, long bytes)
        { File = file; Action = action; Bytes = bytes; }
        public CandidateFile File { get; }
        public string Path => File.Path;
        public string ArchiveName => File.ArchiveName;
        public DiagnosticsAction Action { get; }
        public long Bytes { get; }
    }

    internal static class DiagnosticsBundlePlan
    {
        public static IReadOnlyList<DiagnosticsPlanEntry> Create(IReadOnlyList<CandidateFile> candidates, DiagnosticsBudget budget)
        {
            long remaining = budget.TotalBytes;
            var entries = new List<DiagnosticsPlanEntry>();
            foreach (var candidate in candidates.OrderByDescending(file => file.LastWriteTimeUtc).ThenBy(file => file.Path, StringComparer.Ordinal))
            {
                if (candidate.Size < 0) throw new ArgumentOutOfRangeException(nameof(candidates));
                if (!candidate.Include || string.Equals(System.IO.Path.GetExtension(candidate.Path), ".dmp", StringComparison.OrdinalIgnoreCase))
                { entries.Add(new DiagnosticsPlanEntry(candidate, DiagnosticsAction.ListOnly, 0)); continue; }
                // Only line-based logs survive tail truncation; a cut structured report could keep a secret value without its key.
                if (candidate.Size > budget.FileBytes && !IsLineLog(candidate.Path))
                { entries.Add(new DiagnosticsPlanEntry(candidate, DiagnosticsAction.ListOnly, 0)); continue; }
                long bytes = Math.Min(candidate.Size, budget.FileBytes);
                if (bytes > remaining)
                { entries.Add(new DiagnosticsPlanEntry(candidate, DiagnosticsAction.SkippedBudget, 0)); continue; }
                remaining -= bytes;
                entries.Add(new DiagnosticsPlanEntry(candidate, candidate.Size > bytes ? DiagnosticsAction.Truncate : DiagnosticsAction.Include, bytes));
            }
            return entries.AsReadOnly();
        }

        static bool IsLineLog(string path)
        {
            string extension = System.IO.Path.GetExtension(path);
            return string.Equals(extension, ".log", StringComparison.OrdinalIgnoreCase) || string.Equals(extension, ".txt", StringComparison.OrdinalIgnoreCase)
                || System.Text.RegularExpressions.Regex.IsMatch(path, @"\.log\.\d+$", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        }
    }
}
