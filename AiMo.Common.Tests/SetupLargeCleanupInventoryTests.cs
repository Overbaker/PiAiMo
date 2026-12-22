// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using AiMo.Common.Installation;
using Newtonsoft.Json.Linq;
using Xunit;

namespace AiMo.Common.Tests
{
    public class SetupLargeCleanupInventoryTests
    {
        [Fact]
        public void CleanupPendingInstall_WithTwentyThousandEntries_RoundtripsAndRestoresInventory()
        {
            const int entryCount = 20000;
            var entries = new Dictionary<string, string?>(StringComparer.Ordinal)
            {
                ["lib"] = null,
                ["lib/connector"] = null,
                ["lib/connector/node_modules"] = null,
                ["lib/connector/node_modules/@aimo"] = null,
            };
            string fileHash = new string('a', 64);
            for (int package = 0; package < 1000; package++)
            {
                string packagePath = $"lib/connector/node_modules/@aimo/dependency-package-{package:D4}";
                entries.Add(packagePath, null);
                entries.Add(packagePath + "/dist", null);
                for (int file = 0; file < 18 && entries.Count < entryCount; file++)
                    entries.Add($"{packagePath}/dist/runtime-module-{file:D2}.js", fileHash);
            }
            Assert.Equal(entryCount, entries.Count);

            // Match Files.TreeDigest: ordinal-sorted file paths, NUL, hashes,
            // joined by LF with no trailing newline. Directories are excluded.
            string digestInput = string.Join("\n", entries
                .Where(entry => entry.Value != null)
                .Select(entry => entry.Key + "\0" + entry.Value)
                .OrderBy(line => line, StringComparer.Ordinal));
            string oldTreeHash = Convert.ToHexString(
                SHA256.HashData(Encoding.UTF8.GetBytes(digestInput))).ToLowerInvariant();
            var record = new SetupJournalRecord
            {
                Operation = "install",
                Id = "1234567890abcdef1234567890abcdef",
                Revision = 20,
                Stage = "cleanup-pending",
                Destination = @"D:\AiMoOutput",
                Version = "1.4.0.0",
                ManifestHash = new string('b', 64),
                OldTreeHash = oldTreeHash,
                NewTreeHash = new string('c', 64),
                CreatedUtc = "2026-10-26T00:00:00.0000000+00:00",
                Steps = new List<SetupStep>
                {
                    new SetupStep { Kind = "create-staging", Completed = true },
                    new SetupStep { Kind = "move-old", Completed = true },
                    new SetupStep { Kind = "move-new", Completed = true },
                },
                CleanupEntries = entries,
            };

            byte[] encoded = SetupJournalCodec.Encode(record);
            // Keep the fixture large enough to exercise the journal-size regression.
            Assert.True(encoded.Length > 2 * 1024 * 1024);
            var decoded = SetupJournalCodec.Decode(encoded, record.Id);
            Assert.True(JToken.DeepEquals(JObject.FromObject(record), JObject.FromObject(decoded)));

            var inventory = SetupCleanupInventory.FromJournal(decoded);
            Assert.Equal(record.Backup, inventory.Root);
            var restoredEntries = inventory.Entries;
            Assert.Equal(entryCount, restoredEntries.Count);
            foreach (var entry in entries)
            {
                Assert.True(restoredEntries.TryGetValue(entry.Key, out var hash), entry.Key);
                Assert.Equal(entry.Value, hash);
            }
        }
    }
}
