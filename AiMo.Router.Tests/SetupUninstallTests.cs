// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Installation;
using Newtonsoft.Json.Linq;
using System.Security.Cryptography;
using System.Text;

namespace AiMo.Router.Tests;

public class SetupUninstallTests
{
    private static readonly string Hash = new('a', 64);
    private static SetupJournalRecord Record() => new()
    {
        Operation = "uninstall", Id = Guid.NewGuid().ToString("N"), Revision = 1, Stage = "registering",
        Destination = @"C:\Program Files\AiMoOutput", Version = "2026.9.15.1", OldTreeHash = Hash, ManifestHash = Hash,
        CreatedUtc = DateTimeOffset.UtcNow.ToString("o"), Steps = [new() { Kind = "move-old", Completed = true }],
    };
    private static SetupStep Removal(SetupJournalRecord record) => new()
    {
        Kind = "registry-remove", Key = @"Software\AiMoOutput", Name = "InstallDir", KeyExisted = true, ValueExisted = true,
        ValueKind = 1, Before = new JValue(record.Destination),
    };

    [Fact]
    public void RemovalRecoversDirectoryWithoutActivatingOrDisplacingANewTree()
    {
        var r = Record();
        var plan = SetupRecoveryPlan.Create(r, null, null, Hash, null);
        Assert.True(plan.RestoreOld); Assert.False(plan.MoveNewAside);
        plan = SetupRecoveryPlan.Create(r, Hash, null, null, null);
        Assert.False(plan.RestoreOld); Assert.False(plan.MoveNewAside);
        Assert.Throws<IOException>(() => SetupRecoveryPlan.Create(r, Hash, null, Hash, null));
    }

    [Fact]
    public void RemovedRegistryValueRestoresOnlyAbsentOrKnownPreimage()
    {
        var r = Record(); r.Steps.Add(Removal(r));
        Assert.Equal(SetupRestoreDecision.RestoreBefore, SetupMetadataRecovery.Registry(r, 1, false, 0, null));
        Assert.Equal(SetupRestoreDecision.AlreadyRestored, SetupMetadataRecovery.Registry(r, 1, true, 1, new JValue(r.Destination)));
        Assert.Equal(SetupRestoreDecision.Conflict, SetupMetadataRecovery.Registry(r, 1, true, 1, new JValue("external")));
        Assert.Equal(SetupRestoreDecision.Conflict, SetupMetadataRecovery.Registry(r, 1, true, 2, new JValue(r.Destination)));
    }

    [Theory]
    [InlineData("new-move-intent")][InlineData("new-active")]
    public void RemovalRejectsActivationStages(string stage)
    { var r = Record(); r.Stage = stage; Assert.Throws<InvalidDataException>(() => SetupJournalCodec.Encode(r)); }

    [Fact]
    public void RemovalCannotUseInstallWritesOrRemoveAnUnownedRegistryValue()
    {
        var r = Record(); r.Steps.Add(new SetupStep { Kind = "move-new" });
        Assert.Throws<InvalidDataException>(() => SetupJournalCodec.Encode(r));
        r.Steps.RemoveAt(1); var step = Removal(r); step.Before = new JValue("someone-else"); r.Steps.Add(step);
        Assert.Throws<InvalidDataException>(() => SetupJournalCodec.Encode(r));
        step.Before = new JValue(r.Destination); r.NewTreeHash = Hash;
        Assert.Throws<InvalidDataException>(() => SetupJournalCodec.Encode(r));
    }

    [Fact]
    public void RemovalCleanupRequiresAnAbsentActiveTree()
    {
        var r = Record(); r.Stage = "committed";
        r.OldTreeHash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes("AiMo.Launcher.exe\0" + Hash))).ToLowerInvariant();
        var files = new Dictionary<string, string?> { ["AiMo.Launcher.exe"] = Hash };
        var inventory = SetupCleanupInventory.Capture(r, r.Backup, files);
        Assert.Single(inventory.Remaining(r, r.Backup, null, files));
        Assert.Throws<InvalidDataException>(() => inventory.Remaining(r, r.Backup, Hash, files));
        r.CleanupEntries = files;
        Assert.Equal("uninstall", SetupJournalCodec.Decode(SetupJournalCodec.Encode(r), r.Id).Operation);
    }

    [Fact]
    public void NsisUninstallHasNoFileOrRegistryDeletionOutsideTheHelper()
    {
        string root = AiMo.TestSupport.RepoLayout.Root;
        string nsi = File.ReadAllText(Path.Combine(root, "deploy/workbench/windows/AiMoOutput.nsi"));
        string section = nsi.Substring(nsi.IndexOf("Section \"Uninstall\"", StringComparison.Ordinal));
        Assert.Contains("uninstall \"$INSTDIR\"", section);
        Assert.DoesNotContain("DeleteReg", section); Assert.DoesNotContain("  Delete ", section); Assert.DoesNotContain("RMDir", section);
        Assert.DoesNotContain("${DELETE_LIST}", section);
    }
}
