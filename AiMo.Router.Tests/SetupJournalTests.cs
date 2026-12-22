// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Installation;
using Newtonsoft.Json.Linq;
using System.Security.Cryptography;
using System.Text;

namespace AiMo.Router.Tests;

public class SetupJournalTests
{
    [Fact]
    public void ResumedSessionReadsPublishedRevisionAndRejectsStaleWriter()
    {
        using var f = new Fixture(); var record = NewRecord(); var original = new SetupJournalSession(f.Store, record);
        f.FailAfterRevision = 2;
        Assert.Throws<IOException>(() => original.Save("rolling-back"));
        f.FailAfterRevision = long.MaxValue;
        var resumed = new SetupJournalSession(f.Store, record.Id);
        Assert.Equal(2, resumed.Snapshot.Revision);
        Assert.Equal("rolling-back", resumed.Snapshot.Stage);
        resumed.Save("rolled-back");
        Assert.Throws<IOException>(() => original.Save("rolling-back"));
        Assert.Equal("rolled-back", f.Store.Read(record.Id).Stage);
    }

    [Fact]
    public void ResumedCommitCannotBeRolledBackEvenAfterAcknowledgementFailure()
    {
        using var f = new Fixture(); var session = ReadyForMetadata(f.Store);
        session.Save("registering"); session.Save("verified");
        f.FailAfterRevision = session.Snapshot.Revision + 1;
        Assert.Throws<IOException>(() => session.Save("committed"));
        f.FailAfterRevision = long.MaxValue;
        var resumed = new SetupJournalSession(f.Store, session.Snapshot.Id);
        Assert.Equal("committed", resumed.Snapshot.Stage);
        Assert.Throws<InvalidDataException>(() => resumed.Save("rolling-back"));
        resumed.Save("cleanup-pending");
        Assert.Equal("cleanup-pending", f.Store.Read(session.Snapshot.Id).Stage);
    }

    [Theory]
    [InlineData(false, 0, null, (int)SetupRestoreDecision.AlreadyRestored)]
    [InlineData(true, 1, "2026.9.14.1", (int)SetupRestoreDecision.RestoreBefore)]
    [InlineData(true, 2, "2026.9.14.1", (int)SetupRestoreDecision.Conflict)]
    [InlineData(true, 1, "external-change", (int)SetupRestoreDecision.Conflict)]
    public void RegistryRecoveryDoesNotOverwriteExternalChanges(bool exists, int kind, string? value, int expected)
    {
        var record = NewRecord();
        record.Steps.Add(new SetupStep { Kind = "registry", Key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\AiMoOutput", Name = "DisplayVersion", After = record.Version });
        Assert.Equal(expected, (int)SetupMetadataRecovery.Registry(record, 0, exists, kind, value == null ? null : new JValue(value)));
    }

    private static SetupJournalRecord NewRecord() => new()
    {
        Id = Guid.NewGuid().ToString("N"), Revision = 1, Destination = @"C:\Program Files\AiMoOutput", Version = "2026.9.14.1",
        ManifestHash = new string('a', 64), CreatedUtc = DateTimeOffset.UtcNow.ToString("o"),
    };

    private sealed class Fixture : IDisposable
    {
        internal string Root = Path.Combine(Path.GetTempPath(), "aimo-journal-" + Guid.NewGuid().ToString("N"));
        internal bool RefuseCreate;
        internal long FailAfterRevision = long.MaxValue;
        internal SetupJournalStore Store;
        internal Fixture()
        {
            Directory.CreateDirectory(Root);
            Store = new(Root, path => RefuseCreate ? throw new IOException("injected disk failure") : new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough), path =>
            {
                Assert.True(path == Root || path.StartsWith(Root + Path.DirectorySeparatorChar, StringComparison.Ordinal));
                if (File.Exists(path) || Directory.Exists(path)) Assert.False((File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0);
                if (path.EndsWith(".json", StringComparison.Ordinal) && File.Exists(path) && Store.ReadRevisionForTest(path) == FailAfterRevision)
                    throw new IOException("injected acknowledgement failure");
            });
        }
        public void Dispose() { Directory.Delete(Root, true); }
    }

    [Fact]
    public void InitialRecordRoundTripsAndSurvivesASeparateStoreInstance()
    {
        using var f = new Fixture(); var record = NewRecord(); var session = new SetupJournalSession(f.Store, record);
        var other = new SetupJournalStore(f.Root, _ => throw new Exception("read only"), _ => { });
        var restored = other.Read(record.Id);
        Assert.Equal("preparing", restored.Stage); Assert.True(restored.BlocksMutation);
        Assert.Equal(1, restored.Revision); Assert.Equal(record.Id, other.ReadAll().Single().Id);
        Assert.Equal(record.Destination + ".backup-" + record.Id, restored.Backup);
    }

    [Fact]
    public void FailedPersistenceDoesNotAuthorizeTheNextSideEffect()
    {
        using var f = new Fixture(); var record = NewRecord(); var session = new SetupJournalSession(f.Store, record);
        f.RefuseCreate = true; bool moved = false;
        Assert.Throws<IOException>(() => { session.Intent("preparing", new SetupStep { Kind = "create-staging" }); moved = true; });
        Assert.False(moved); Assert.Empty(f.Store.Read(record.Id).Steps); Assert.Equal(1, session.Snapshot.Revision);
    }

    [Fact]
    public void AnAcknowledgementFailureMayLeavePublishedIntentButNeverAuthorizesItsSideEffect()
    {
        using var f = new Fixture(); var record = NewRecord(); var session = new SetupJournalSession(f.Store, record);
        f.FailAfterRevision = 2; bool moved = false;
        Assert.Throws<IOException>(() => { session.Intent("preparing", new SetupStep { Kind = "create-staging" }); moved = true; });
        Assert.False(moved); Assert.Equal(1, session.Snapshot.Revision);
        f.FailAfterRevision = long.MaxValue;
        Assert.Equal(2, f.Store.Read(record.Id).Revision);
        Assert.True(f.Store.Read(record.Id).BlocksMutation);
    }

    [Fact]
    public void CommitAcknowledgementFailureCanPublishCommittedStateWhileMemoryRemainsVerified()
    {
        using var f = new Fixture(); var session = ReadyForMetadata(f.Store);
        int index = session.Intent("registering", new SetupStep { Kind = "shortcut", After = session.Snapshot.Destination + @"\AiMo.Launcher.exe" });
        session.Complete("registering", index); session.Save("verified");
        f.FailAfterRevision = session.Snapshot.Revision + 1;
        Assert.Throws<IOException>(() => session.Save("committed"));
        Assert.Equal("verified", session.Snapshot.Stage);
        f.FailAfterRevision = long.MaxValue;
        Assert.Equal("committed", f.Store.Read(session.Snapshot.Id).Stage);
    }

    [Fact]
    public void WindowsCallerRecordsIntentBeforeMutationAndDoesNotRollBackAnUncertainCommit()
    {
        string source = File.ReadAllText(AiMo.TestSupport.RepoLayout.PathOf(AiMo.TestSupport.RepoProject.Setup, "Transaction.cs"));
        Assert.True(source.IndexOf("journal.Intent(\"old-move-intent\"", StringComparison.Ordinal) < source.IndexOf("Directory.Move(destination, backup)", StringComparison.Ordinal));
        Assert.True(source.IndexOf("journal.Intent(\"new-move-intent\"", StringComparison.Ordinal) < source.IndexOf("Directory.Move(staging, destination)", StringComparison.Ordinal));
        Assert.True(source.IndexOf("commitAttempted = true", StringComparison.Ordinal) < source.IndexOf("journal.Save(\"committed\")", StringComparison.Ordinal));
        Assert.True(source.IndexOf("if (commitAttempted)", StringComparison.Ordinal) < source.IndexOf("Recovery.Run(id)", StringComparison.Ordinal));
        Assert.DoesNotContain("undo.Pop()", source);
        Assert.DoesNotContain("Files.Cleanup(staging)", source);
        string entry = File.ReadAllText(AiMo.TestSupport.RepoLayout.PathOf(AiMo.TestSupport.RepoProject.Setup, "Program.cs"));
        Assert.True(entry.IndexOf("JournalStorage.RequireNoInterruptedTransaction()", StringComparison.Ordinal) < entry.IndexOf("Transaction.Install(", StringComparison.Ordinal));
    }

    [Fact]
    public void EveryMoveIntentIsReadableBeforeItsCompletion()
    {
        using var f = new Fixture(); var record = NewRecord(); record.OldTreeHash = new string('b', 64);
        var session = new SetupJournalSession(f.Store, record);
        int stage = session.Intent("preparing", new SetupStep { Kind = "create-staging" }); session.Complete("preparing", stage);
        session.Save("prepared", r => r.NewTreeHash = new string('c', 64));
        int move = session.Intent("old-move-intent", new SetupStep { Kind = "move-old" });
        Assert.Equal("old-move-intent", f.Store.Read(record.Id).Stage); Assert.False(f.Store.Read(record.Id).Steps.Last().Completed);
        session.Complete("old-moved", move);
        move = session.Intent("new-move-intent", new SetupStep { Kind = "move-new" });
        Assert.True(f.Store.Read(record.Id).BlocksMutation);
        session.Complete("new-active", move); Assert.Equal("new-active", f.Store.Read(record.Id).Stage);
    }

    [Fact]
    public void RegistryAndShortcutSnapshotsPersistBeforeMutationAndCannotBeRewritten()
    {
        using var f = new Fixture(); var session = ReadyForMetadata(f.Store);
        var op = new SetupStep { Kind = "registry", Key = @"Software\AiMoOutput", Name = "InstallDir", KeyExisted = true, ValueExisted = true, ValueKind = 2, Before = new JValue(@"%ProgramFiles%\AiMoOutput"), After = session.Snapshot.Destination };
        int index = session.Intent("registering", op);
        op.After = "tampered";
        var saved = f.Store.Read(session.Snapshot.Id);
        Assert.Equal(@"%ProgramFiles%\AiMoOutput", saved.Steps[index].Before!.Value<string>()); Assert.Equal(2, saved.Steps[index].ValueKind);
        Assert.Equal(session.Snapshot.Destination, session.Snapshot.Steps[index].After);
        session.Complete("registering", index);
        Assert.Throws<InvalidDataException>(() => session.Save("registering", r => r.Steps[index].Before = new JValue("rewritten")));
        string link = Convert.ToBase64String(new byte[] { 1, 2, 3 });
        index = session.Intent("registering", new SetupStep { Kind = "shortcut", Before = new JValue(link), After = session.Snapshot.Destination + @"\AiMo.Launcher.exe" });
        Assert.Equal(link, f.Store.Read(session.Snapshot.Id).Steps[index].Before!.Value<string>());
    }

    private static SetupJournalSession ReadyForMetadata(SetupJournalStore store)
    {
        var session = new SetupJournalSession(store, NewRecord());
        int index = session.Intent("preparing", new SetupStep { Kind = "create-staging" }); session.Complete("preparing", index);
        session.Save("prepared", r => r.NewTreeHash = new string('c', 64));
        index = session.Intent("new-move-intent", new SetupStep { Kind = "move-new" }); session.Complete("new-active", index);
        return session;
    }

    [Fact]
    public void IncompleteIntentCannotCommitAndCommittedInstallationCannotRollBack()
    {
        using var f = new Fixture(); var session = ReadyForMetadata(f.Store);
        int index = session.Intent("registering", new SetupStep { Kind = "shortcut", After = session.Snapshot.Destination + @"\AiMo.Launcher.exe" });
        Assert.Throws<InvalidDataException>(() => session.Save("verified"));
        session.Complete("registering", index); session.Save("verified"); session.Save("committed");
        Assert.False(session.Snapshot.BlocksMutation);
        Assert.Throws<InvalidDataException>(() => session.Save("rolling-back"));
        session.Save("cleanup-pending"); Assert.False(f.Store.Read(session.Snapshot.Id).BlocksMutation);
        session.Save("done"); Assert.Throws<InvalidDataException>(() => session.Save("preparing"));
    }

    [Theory]
    [InlineData("C:\\Users\\someone\\.aimo\\AiMoOutput")]
    [InlineData("C:\\Program Files\\..\\AiMoOutput")]
    [InlineData("\\\\server\\share\\AiMoOutput")]
    [InlineData("C:\\")]
    [InlineData("C:\\Program Files\\CON\\AiMoOutput")]
    public void DangerousJournalRootsAreRejected(string root)
    {
        var record = NewRecord(); record.Destination = root;
        Assert.Throws<InvalidDataException>(() => SetupJournalCodec.Encode(record));
    }

    [Fact]
    public void IdentityUnknownFieldsDuplicateFieldsCorruptionAndMissingFieldsFailClosed()
    {
        var record = NewRecord(); byte[] encoded = SetupJournalCodec.Encode(record);
        Assert.Throws<InvalidDataException>(() => SetupJournalCodec.Decode(encoded, Guid.NewGuid().ToString("N")));
        var envelope = JObject.Parse(Encoding.UTF8.GetString(encoded)); envelope["sha256"] = new string('0', 64);
        Assert.Throws<InvalidDataException>(() => SetupJournalCodec.Decode(Encoding.UTF8.GetBytes(envelope.ToString()), record.Id));
        foreach (string body in new[] {
            JObject.FromObject(record).ToString().Replace("\"preparing\"", "\"unknown\""),
            JObject.FromObject(record).ToString().Replace("\"Schema\":", "\"Extra\": 1, \"Schema\":"),
            JObject.FromObject(record).ToString().Replace("\"Schema\":", "\"Id\": \"duplicate\", \"Schema\":"),
            JObject.FromObject(record).ToString().Replace("\"Stage\": \"preparing\",", ""),
        }) Assert.ThrowsAny<Exception>(() => SetupJournalCodec.Decode(Envelope(body), record.Id));
        Assert.ThrowsAny<Exception>(() => SetupJournalCodec.Decode(new byte[SetupJournalCodec.MaxBytes + 1], record.Id));
    }

    private static byte[] Envelope(string body)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(body);
        return Encoding.UTF8.GetBytes(new JObject { ["schema"] = "aimo.setup-envelope/v1", ["sha256"] = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant(), ["payload"] = Convert.ToBase64String(bytes) }.ToString());
    }

    [Fact]
    public void RegistryOperationsCannotTargetOtherKeysOrAnArbitraryElevatedCommand()
    {
        var record = NewRecord();
        record.Steps.Add(new SetupStep { Kind = "registry", Key = @"Software\Microsoft\Windows\CurrentVersion\Run", Name = "AiMo", After = "evil.exe" });
        Assert.Throws<InvalidDataException>(() => SetupJournalCodec.Encode(record));
        record.Steps[0].Key = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\AiMoOutput";
        record.Steps[0].Name = "UninstallString";
        Assert.Throws<InvalidDataException>(() => SetupJournalCodec.Encode(record));
    }

    [Theory]
    [InlineData(1, "\"prior\"")]
    [InlineData(2, "\"%ProgramFiles%\\\\AiMoOutput\"")]
    [InlineData(4, "-2147483648")]
    [InlineData(11, "9223372036854775807")]
    [InlineData(7, "[\"first\",\"second\"]")]
    [InlineData(3, "\"AQID\"")]
    [InlineData(-1, "\"AQID\"")]
    public void RegistrySnapshotsKeepTheirOriginalTypes(int kind, string value)
    {
        var record = NewRecord();
        record.Steps.Add(new SetupStep { Kind = "registry", Key = @"Software\AiMoOutput", Name = "InstallDir", KeyExisted = true, ValueExisted = true, ValueKind = kind, Before = JToken.Parse(value), After = record.Destination });
        var restored = SetupJournalCodec.Decode(SetupJournalCodec.Encode(record), record.Id);
        Assert.Equal(kind, restored.Steps[0].ValueKind); Assert.True(JToken.DeepEquals(record.Steps[0].Before, restored.Steps[0].Before));
    }

    [Fact]
    public void StaleRevisionsAndMalformedStoredEntriesAreNeverTreatedAsEmptyState()
    {
        using var f = new Fixture(); var record = NewRecord(); var session = new SetupJournalSession(f.Store, record);
        session.Intent("preparing", new SetupStep { Kind = "create-staging" });
        record.Revision = 2;
        Assert.Throws<IOException>(() => f.Store.Write(record, 1));
        File.WriteAllText(Path.Combine(f.Root, "unexpected.json"), "{}");
        Assert.Throws<InvalidDataException>(() => f.Store.ReadAll());
    }
}

internal static class SetupJournalTestReads
{
    internal static long ReadRevisionForTest(this SetupJournalStore _, string path)
    {
        string id = Path.GetFileNameWithoutExtension(path);
        return SetupJournalCodec.Decode(File.ReadAllBytes(path), id).Revision;
    }
}
