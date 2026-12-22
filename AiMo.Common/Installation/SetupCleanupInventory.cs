// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace AiMo.Common.Installation
{
    /// <summary>
    /// Immutable ownership evidence for an old program tree. Null values are
    /// directories; file values are SHA-256. The native caller must persist this
    /// evidence in protected storage before deleting anything, and independently
    /// check ACLs/reparse points/identity while holding the machine mutex.
    /// This class never performs IO or authorizes an arbitrary root.
    /// </summary>
    internal sealed class SetupCleanupInventory
    {
        private readonly Dictionary<string, string?> entries;
        private readonly string id, destination, oldHash, operation;
        private readonly string? newHash;
        internal string Root { get; }
        internal IReadOnlyDictionary<string, string?> Entries =>
            new System.Collections.ObjectModel.ReadOnlyDictionary<string, string?>(new Dictionary<string, string?>(entries, StringComparer.Ordinal));

        private SetupCleanupInventory(SetupJournalRecord record, Dictionary<string, string?> entries)
        {
            this.entries = entries; id = record.Id; destination = record.Destination;
            oldHash = record.OldTreeHash!; newHash = record.NewTreeHash; operation = record.Operation; Root = record.Backup;
        }

        internal static SetupCleanupInventory Capture(SetupJournalRecord record, string root,
            IEnumerable<KeyValuePair<string, string?>> observed)
        {
            RequireCommitted(record);
            if (!string.Equals(root, record.Backup, StringComparison.Ordinal)) throw new InvalidDataException("Cleanup root is not this transaction's backup.");
            var entries = ValidateEntries(observed);
            if (Digest(entries) != record.OldTreeHash) throw new InvalidDataException("Initial cleanup inventory differs from the recorded old tree.");
            return new SetupCleanupInventory(record, entries);
        }

        internal static SetupCleanupInventory FromJournal(SetupJournalRecord record)
        {
            RequireCommitted(record);
            if (record.CleanupEntries == null) throw new InvalidDataException("No persisted cleanup evidence.");
            return new SetupCleanupInventory(record, ValidateEntries(record.CleanupEntries));
        }

        // Called by the journal codec: deliberately does not call that codec
        // recursively. Terminal records retain the same evidence for diagnostics.
        internal static void ValidateJournalInventory(SetupJournalRecord record)
        {
            if (record.Stage != "committed" && record.Stage != "cleanup-pending" && record.Stage != "done")
                throw new InvalidDataException("Cleanup evidence precedes commit.");
            if (record.OldTreeHash == null || (record.Operation == "install" && record.NewTreeHash == null) || record.CleanupEntries == null ||
                record.Steps.Count(s => s.Kind == "move-old" && s.Completed) != 1 || Digest(ValidateEntries(record.CleanupEntries)) != record.OldTreeHash)
                throw new InvalidDataException("Persisted cleanup evidence does not match the original old tree.");
        }

        // A plan is a snapshot, not a filesystem capability: re-observe/check
        // each path before removal, and only remove directories non-recursively.
        internal string[] Remaining(SetupJournalRecord record, string root, string? activeTreeHash,
            IEnumerable<KeyValuePair<string, string?>> observed)
        {
            RequireCommitted(record);
            if (record.Operation != operation || record.Id != id || record.Destination != destination || record.OldTreeHash != oldHash || record.NewTreeHash != newHash ||
                root != Root || activeTreeHash != newHash) throw new InvalidDataException("Cleanup identity or active installation changed.");
            var current = ValidateEntries(observed);
            foreach (var item in current)
                if (!entries.TryGetValue(item.Key, out var expected) || expected != item.Value)
                    throw new InvalidDataException("Cleanup content changed: " + item.Key);
            // Files first; deepest directories last. No recursive wildcard delete.
            return current.Where(p => p.Value != null).Select(p => p.Key).OrderBy(p => p, StringComparer.Ordinal)
                .Concat(current.Where(p => p.Value == null).Select(p => p.Key)
                    .OrderByDescending(p => p.Count(c => c == '/')).ThenBy(p => p, StringComparer.Ordinal)).ToArray();
        }

        private static void RequireCommitted(SetupJournalRecord record)
        {
            SetupJournalCodec.Validate(record);
            if (record.Stage != "committed" && record.Stage != "cleanup-pending")
                throw new InvalidOperationException("Only a committed pending transaction can clean up.");
            if (record.OldTreeHash == null || (record.Operation == "install" && record.NewTreeHash == null) ||
                record.Steps.Count(s => s.Kind == "move-old" && s.Completed) != 1)
                throw new InvalidDataException("No completed old-tree move to clean up.");
        }

        private static Dictionary<string, string?> ValidateEntries(IEnumerable<KeyValuePair<string, string?>> observed)
        {
            if (observed == null) throw new InvalidDataException("Missing cleanup inventory.");
            var entries = new Dictionary<string, string?>(StringComparer.Ordinal);
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var item in observed)
            {
                if (entries.Count >= 200000 || item.Key == null || item.Key.Length > 1024 || !SetupPolicy.SafeRelativeName(item.Key) ||
                    item.Key.IndexOfAny(new[] { '*', '?', '<', '>', '|' }) >= 0 ||
                    item.Key.Split('/').Any(p => p.Equals(".aimo", StringComparison.OrdinalIgnoreCase)) || !names.Add(item.Key))
                    throw new InvalidDataException("Unsafe or duplicate cleanup path.");
                if (item.Value != null && !Regex.IsMatch(item.Value, "^[a-f0-9]{64}$")) throw new InvalidDataException("Invalid cleanup file hash.");
                entries.Add(item.Key, item.Value);
            }
            foreach (var item in entries)
            {
                int slash = item.Key.LastIndexOf('/');
                if (slash >= 0 && (!entries.TryGetValue(item.Key.Substring(0, slash), out var parent) || parent != null))
                    throw new InvalidDataException("Cleanup path lacks its exact directory parent.");
            }
            return entries;
        }

        // Same file-only digest contract as Files.TreeDigest; empty directories
        // are additionally recorded to prevent deleting unobserved directory names.
        private static string Digest(Dictionary<string, string?> entries)
        {
            string body = string.Join("\n", entries.Where(p => p.Value != null).Select(p => p.Key + "\0" + p.Value).OrderBy(p => p, StringComparer.Ordinal));
            using (var hash = SHA256.Create())
                return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(body))).Replace("-", "").ToLowerInvariant();
        }
    }
}
