// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Installation;
using System.Security.Cryptography;
using System.Text;

namespace AiMo.Router.Tests;

public class SetupCleanupTests
{
    [Fact]
    public void NativeCleanupPersistsBeforeHandleDeletionAndRunsOnlyAfterCommit()
    {
        string root = AiMo.TestSupport.RepoLayout.PathOf(AiMo.TestSupport.RepoProject.Setup, "Cleanup.cs");
        string cleanup = File.ReadAllText(root);
        Assert.True(cleanup.IndexOf("journal.Save(\"cleanup-pending\", r => r.CleanupEntries", StringComparison.Ordinal) < cleanup.IndexOf("backup.Delete(relative", StringComparison.Ordinal));
        Assert.Contains("SetupCleanupInventory.FromJournal(record)", cleanup);
        string native = File.ReadAllText(Path.Combine(Path.GetDirectoryName(root)!, "CleanupTree.cs"));
        Assert.Contains("SetFileInformationByHandle(entry.Handle", native);
        Assert.DoesNotContain("Directory.Delete(", native);
        Assert.DoesNotContain("File.Delete(", native);
        string transaction = File.ReadAllText(Path.Combine(Path.GetDirectoryName(root)!, "Transaction.cs"));
        Assert.True(transaction.IndexOf("journal.Save(\"committed\")", StringComparison.Ordinal) < transaction.IndexOf("Cleanup.Run(id)", StringComparison.Ordinal));
        Assert.Contains("try { Cleanup.Run(id); }", transaction);
    }

    private static readonly string FileHash = new('a', 64), NewHash = new('b', 64);
    private static Dictionary<string, string?> Original() => new(StringComparer.Ordinal)
    { ["lib"] = null, ["lib/nested"] = null, ["lib/nested/a.dll"] = FileHash, ["AiMo.Launcher.exe"] = FileHash, ["empty"] = null };
    private static SetupJournalRecord Record() => new()
    {
        Id = Guid.NewGuid().ToString("N"), Revision = 9, Stage = "committed", Destination = @"C:\Program Files\AiMoOutput",
        Version = "2026.9.14.5", CreatedUtc = DateTimeOffset.UtcNow.ToString("o"), ManifestHash = FileHash, NewTreeHash = NewHash,
        OldTreeHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(string.Join("\n", Original().Where(p => p.Value != null)
            .Select(p => p.Key + "\0" + p.Value).OrderBy(p => p, StringComparer.Ordinal))))).ToLowerInvariant(),
        Steps = [new() { Kind = "move-old", Completed = true }, new() { Kind = "move-new", Completed = true }],
    };

    [Fact]
    public void EveryRemovalBoundaryCanBeRetriedWithoutRequiringTheOriginalWholeTree()
    {
        var record = Record(); var current = Original(); var inventory = SetupCleanupInventory.Capture(record, record.Backup, current);
        var order = inventory.Remaining(record, record.Backup, NewHash, current);
        Assert.True(Array.IndexOf(order, "lib/nested/a.dll") < Array.IndexOf(order, "lib/nested"));
        Assert.True(Array.IndexOf(order, "lib/nested") < Array.IndexOf(order, "lib"));
        record.Stage = "cleanup-pending";
        foreach (string path in order)
        {
            Assert.Contains(path, inventory.Remaining(record, record.Backup, NewHash, current));
            current.Remove(path); // simulates a completed delete followed by interruption
            Assert.DoesNotContain(path, inventory.Remaining(record, record.Backup, NewHash, current));
        }
        Assert.Empty(inventory.Remaining(record, record.Backup, NewHash, current));
    }

    [Fact]
    public void PersistedEvidenceSurvivesRestartAndRefusesPartialRecapture()
    {
        var record = Record(); record.CleanupEntries = Original(); record.Stage = "cleanup-pending";
        var reread = SetupJournalCodec.Decode(SetupJournalCodec.Encode(record), record.Id);
        var inventory = SetupCleanupInventory.FromJournal(reread);
        var remaining = Original(); remaining.Remove("AiMo.Launcher.exe");
        Assert.Equal(4, inventory.Remaining(reread, reread.Backup, NewHash, remaining).Length);
        reread.CleanupEntries = remaining;
        Assert.Throws<InvalidDataException>(() => SetupJournalCodec.Encode(reread));
        record.Stage = "verified";
        Assert.Throws<InvalidDataException>(() => SetupJournalCodec.Encode(record));
    }

    [Fact]
    public void StoreResumeCannotRewriteOrForgetCleanupOwnership()
    {
        string root = Path.Combine(Path.GetTempPath(), "aimo-cleanup-journal-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            var store = new SetupJournalStore(root, p => new FileStream(p, FileMode.CreateNew, FileAccess.Write, FileShare.None), _ => { });
            var record = Record(); record.Revision = 1; store.Write(record, 0);
            var session = new SetupJournalSession(store, record.Id);
            session.Save("cleanup-pending", r => r.CleanupEntries = Original());
            var resumed = new SetupJournalSession(store, record.Id);
            Assert.Throws<InvalidDataException>(() => resumed.Save("cleanup-pending", r => r.CleanupEntries = null));
            Assert.Throws<InvalidDataException>(() => resumed.Save("cleanup-pending", r => r.CleanupEntries!.Remove("empty")));
            Assert.Equal(5, SetupCleanupInventory.FromJournal(store.Read(record.Id)).Entries.Count);
            resumed.Save("done");
            Assert.Equal(5, store.Read(record.Id).CleanupEntries!.Count);
        }
        finally { Directory.Delete(root, true); }
    }

    [Fact]
    public void NewOrChangedFilesAndDirectoriesStopTheEntirePlan()
    {
        var record = Record(); var inventory = SetupCleanupInventory.Capture(record, record.Backup, Original());
        foreach (var addition in new[] { new KeyValuePair<string,string?>("unknown", null), new("extra.dll", FileHash), new("AiMo.Launcher.exe", NewHash), new("lib", FileHash) })
        {
            var changed = Original(); changed[addition.Key] = addition.Value;
            Assert.Throws<InvalidDataException>(() => inventory.Remaining(record, record.Backup, NewHash, changed));
        }
    }

    [Theory]
    [InlineData("preparing")][InlineData("prepared")][InlineData("verified")]
    [InlineData("rolling-back")][InlineData("rolled-back")][InlineData("done")]
    public void NonPendingCommittedStatesNeverAuthorizeDeletion(string stage)
    {
        var record = Record(); record.Stage = stage;
        Assert.Throws<InvalidOperationException>(() => SetupCleanupInventory.Capture(record, record.Backup, Original()));
    }

    [Fact]
    public void RootTransactionAndActiveVersionAreBoundAndInputsAreNotAliased()
    {
        var record = Record(); var original = Original(); var inventory = SetupCleanupInventory.Capture(record, record.Backup, original);
        original.Clear();
        Assert.Equal(5, inventory.Entries.Count);
        Assert.Throws<InvalidDataException>(() => inventory.Remaining(record, record.Destination, NewHash, Original()));
        Assert.Throws<InvalidDataException>(() => inventory.Remaining(record, record.Backup, FileHash, Original()));
        var other = Record();
        Assert.Throws<InvalidDataException>(() => inventory.Remaining(other, inventory.Root, NewHash, Original()));
        Assert.Throws<InvalidDataException>(() => SetupCleanupInventory.Capture(record, record.Staging, Original()));
    }

    [Theory]
    [InlineData("../outside")][InlineData("C:/outside")][InlineData(".aimo/pairing.json")]
    [InlineData("lib\\a.dll")][InlineData("lib/a.dll:stream")][InlineData("lib/*.dll")]
    public void UnsafeNamesAreRejected(string path)
    {
        var record = Record(); var entries = Original(); entries.Add(path, FileHash);
        Assert.Throws<InvalidDataException>(() => SetupCleanupInventory.Capture(record, record.Backup, entries));
    }

    [Fact]
    public void CaseAliasesMissingParentsAndInitialHashMismatchAreRejected()
    {
        var record = Record(); var entries = Original(); entries.Add("LIB", null);
        Assert.Throws<InvalidDataException>(() => SetupCleanupInventory.Capture(record, record.Backup, entries));
        entries = Original(); entries.Remove("lib/nested");
        Assert.Throws<InvalidDataException>(() => SetupCleanupInventory.Capture(record, record.Backup, entries));
        entries = Original(); entries["AiMo.Launcher.exe"] = NewHash;
        Assert.Throws<InvalidDataException>(() => SetupCleanupInventory.Capture(record, record.Backup, entries));
    }
}
