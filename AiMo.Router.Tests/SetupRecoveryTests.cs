// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Installation;
using Newtonsoft.Json.Linq;

namespace AiMo.Router.Tests;

public class SetupRecoveryTests
{
    [Fact]
    public void ShortcutTrustIsClassifiedBeforeTransactionAndOnlySafeBranchWrites()
    {
        string install = File.ReadAllText(AiMo.TestSupport.RepoLayout.PathOf(AiMo.TestSupport.RepoProject.Setup, "Transaction.cs"));
        int check = install.IndexOf("Recovery.ValidateShortcutLocation()", StringComparison.Ordinal);
        Assert.True(check >= 0 && check < install.IndexOf("new SetupJournalSession", StringComparison.Ordinal));
        Assert.True(check < install.IndexOf("Directory.Move(", StringComparison.Ordinal));
        string entry = File.ReadAllText(AiMo.TestSupport.RepoLayout.PathOf(AiMo.TestSupport.RepoProject.Setup, "Program.cs"));
        Assert.DoesNotContain("Recovery.ValidateShortcutLocation()", entry);
        Assert.Contains("if (!shortcutSkipped)", install);
        Assert.Contains("PublicShortcutSkipped = shortcutSkipped", install);
        Assert.Contains("? 20 : 0", entry);
    }

    [Fact]
    public void LegacyOwnerCompatibilityIsLimitedToUpgradeInputAndProtectedRollback()
    {
        string install = File.ReadAllText(AiMo.TestSupport.RepoLayout.PathOf(AiMo.TestSupport.RepoProject.Setup, "Transaction.cs"));
        int legacyAudit = install.IndexOf("Files.AuditUpgradeSource(destination)", StringComparison.Ordinal);
        int move = install.IndexOf("Directory.Move(destination, backup)", StringComparison.Ordinal);
        int protect = install.IndexOf("Files.PrepareLegacyRollback(backup, oldHash!)", StringComparison.Ordinal);
        int acknowledge = install.IndexOf("journal.Complete(\"old-moved\", operation)", StringComparison.Ordinal);
        Assert.True(legacyAudit >= 0 && legacyAudit < move);
        Assert.True(move < protect && protect < acknowledge);
        Assert.DoesNotContain("Files.AuditInstalled(destination); oldHash", install);

        string recovery = File.ReadAllText(AiMo.TestSupport.RepoLayout.PathOf(AiMo.TestSupport.RepoProject.Setup, "Recovery.cs"));
        Assert.Contains("digest == record.OldTreeHash", recovery);
        Assert.Contains("Files.PrepareLegacyRollback(path, record.OldTreeHash)", recovery);

        string files = File.ReadAllText(AiMo.TestSupport.RepoLayout.PathOf(AiMo.TestSupport.RepoProject.Setup, "Program.cs"));
        Assert.Contains("Unexpected installation owner at ", files);
        Assert.Contains("Legacy rollback bytes changed before ACL normalization", files);
        Assert.Contains("ProtectAndUnblock(root);", files);
        Assert.Contains("AuditInstalled(root);", files);
    }

    [Fact]
    public void SkippedShortcutIsDurableAndCannotClaimAMutation()
    {
        var record = Record(); record.PublicShortcutSkipped = true;
        Assert.True(SetupJournalCodec.Decode(SetupJournalCodec.Encode(record), record.Id).PublicShortcutSkipped);
        record.Steps.Add(new SetupStep { Kind = "shortcut", After = record.Destination + @"\AiMo.Launcher.exe" });
        Assert.Throws<InvalidDataException>(() => SetupJournalCodec.Encode(record));
    }

    private static readonly string Old = new('a', 64), New = new('b', 64), Other = new('c', 64);
    private static SetupJournalRecord Record(bool upgrade = true) => new()
    {
        Id = Guid.NewGuid().ToString("N"), Revision = 10, Stage = "new-move-intent",
        Destination = @"C:\Program Files\AiMoOutput", Version = "2026.9.14.3", CreatedUtc = DateTimeOffset.UtcNow.ToString("o"),
        ManifestHash = Old, OldTreeHash = upgrade ? Old : null, NewTreeHash = New,
        Steps = upgrade
            ? [new() { Kind = "create-staging", Completed = true }, new() { Kind = "move-old", Completed = true }, new() { Kind = "move-new" }]
            : [new() { Kind = "create-staging", Completed = true }, new() { Kind = "move-new" }],
    };

    [Fact]
    public void UpgradeRecoveryIsIdempotentAcrossBothDirectoryMoves()
    {
        var record = Record();
        var initial = SetupRecoveryPlan.Create(record, New, null, Old, null);
        Assert.True(initial.MoveNewAside); Assert.True(initial.RestoreOld);
        var displaced = SetupRecoveryPlan.Create(record, null, null, Old, New);
        Assert.False(displaced.MoveNewAside); Assert.True(displaced.RestoreOld);
        var restored = SetupRecoveryPlan.Create(record, Old, null, null, New);
        Assert.False(restored.MoveNewAside); Assert.False(restored.RestoreOld);
    }

    [Fact]
    public void IntentDoesNotProveRenameHappened()
    {
        var record = Record();
        var plan = SetupRecoveryPlan.Create(record, null, New, Old, null);
        Assert.False(plan.MoveNewAside); Assert.True(plan.RestoreOld);
        record.Stage = "old-move-intent"; record.Steps.RemoveAt(2);
        plan = SetupRecoveryPlan.Create(record, Old, New, null, null);
        Assert.False(plan.MoveNewAside); Assert.False(plan.RestoreOld);
    }

    [Fact]
    public void FreshInstallRecoveryLeavesOriginalAbsenceAndPreservesFailedNewTree()
    {
        var record = Record(false);
        var plan = SetupRecoveryPlan.Create(record, New, null, null, null);
        Assert.True(plan.MoveNewAside); Assert.False(plan.RestoreOld);
        plan = SetupRecoveryPlan.Create(record, null, null, null, New);
        Assert.False(plan.MoveNewAside); Assert.False(plan.RestoreOld);
    }

    [Fact]
    public void InterruptedPreparationDoesNotAuthorizeDeletingPartialStaging()
    {
        var record = Record(); record.Stage = "preparing"; record.NewTreeHash = null;
        record.Steps.RemoveRange(1, 2);
        var plan = SetupRecoveryPlan.Create(record, Old, Other, null, null);
        Assert.False(plan.MoveNewAside); Assert.False(plan.RestoreOld);
    }

    [Theory]
    [InlineData("other", null, "old", null)]
    [InlineData("new", null, "other", null)]
    [InlineData("new", "new", "old", null)]
    [InlineData("new", null, "old", "new")]
    [InlineData(null, null, null, "new")]
    [InlineData("old", "other", null, null)]
    public void UnknownMissingOrDuplicateTreesRefuseRecovery(string? dest, string? staging, string? backup, string? failed)
    {
        string? Hash(string? value) => value switch { "old" => Old, "new" => New, "other" => Other, _ => null };
        Assert.Throws<IOException>(() => SetupRecoveryPlan.Create(Record(), Hash(dest), Hash(staging), Hash(backup), Hash(failed)));
    }

    [Theory]
    [InlineData("committed")]
    [InlineData("cleanup-pending")]
    [InlineData("done")]
    public void CommittedStatesNeverProduceRollbackPlan(string stage)
    {
        var record = Record(); record.Stage = stage; record.Steps.Last().Completed = true;
        Assert.Throws<InvalidOperationException>(() => SetupRecoveryPlan.Create(record, New, null, Old, null));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void OriginalRegistryValueIsRecognizedRegardlessOfIntentCompletion(bool completed)
    {
        var record = Record(); record.Steps.Add(new SetupStep { Kind = "registry", Key = @"Software\AiMoOutput", Name = "InstallDir",
            After = record.Destination, KeyExisted = true, ValueExisted = true, ValueKind = 2,
            Before = new JValue(@"%ProgramFiles%\AiMoOutput"), Completed = completed });
        int i = record.Steps.Count - 1;
        Assert.Equal(SetupRestoreDecision.AlreadyRestored, SetupMetadataRecovery.Registry(record, i, true, 2, new JValue(@"%ProgramFiles%\AiMoOutput")));
        Assert.Equal(SetupRestoreDecision.Conflict, SetupMetadataRecovery.Registry(record, i, false, 0, null));
        Assert.Equal(SetupRestoreDecision.RestoreBefore, SetupMetadataRecovery.Registry(record, i, true, 1, new JValue(record.Destination)));
    }
}
