// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using AiMo.Host.Runtime;
using AiMo.TestSupport;

namespace AiMo.Common.Tests;

public class GhHostFollowupTests
{
    [Fact]
    public void References_LaterDeletionNamesEachMissingIdAndRecoveryClearsIt()
    {
        var ids = new[] { Guid.NewGuid(), Guid.NewGuid() };
        var present = ids.ToHashSet();
        Assert.Empty(GhParameterReferencePolicy.MissingReferenceMessages(ids, present.Contains));
        present.Remove(ids[0]);
        Assert.Contains(ids[0].ToString(), Assert.Single(GhParameterReferencePolicy.MissingReferenceMessages(ids, present.Contains)));
        Assert.Equal(2, GhParameterReferencePolicy.MissingReferenceMessages(ids, _ => false).Length);
        present.Add(ids[0]);
        Assert.Empty(GhParameterReferencePolicy.MissingReferenceMessages(ids, present.Contains));
    }

    [Fact]
    public void References_EmptyBatchDoesNotWriteOrAdvance()
    {
        int count = GhParameterReferencePolicy.Apply(false, Array.Empty<Guid>(), _ => true,
            () => Assert.Fail("write"), () => Assert.Fail("generation"), () => Assert.Fail("enable"), () => Assert.Fail("solve"));
        Assert.Equal(0, count);
    }

    [Fact]
    public void References_RefuseWiresAndAllMissingIdsBeforeAnyWrite()
    {
        var ids = new[] { Guid.NewGuid(), Guid.NewGuid() };
        var calls = new List<string>();
        var ex = Assert.Throws<OperationRefusalException>(() => GhParameterReferencePolicy.Apply(true, ids,
            _ => false, () => calls.Add("write"), () => calls.Add("generation"), () => calls.Add("enable"), () => calls.Add("solve")));
        Assert.Equal("parameter_has_source", ex.Code);
        ex = Assert.Throws<OperationRefusalException>(() => GhParameterReferencePolicy.Apply(false, ids,
            _ => false, () => calls.Add("write"), () => calls.Add("generation"), () => calls.Add("enable"), () => calls.Add("solve")));
        Assert.All(ids, id => Assert.Contains(id.ToString(), ex.Message));
        Assert.Empty(calls);
    }

    [Fact]
    public void References_SeededRefusalsAreAtomicAndSuccessAdvancesBeforeSolving()
    {
        var random = new Random(150617);
        for (int trial = 0; trial < 300; trial++)
        {
            var ids = Enumerable.Range(0, random.Next(1, 20)).Select(_ => { var b = new byte[16]; random.NextBytes(b); return new Guid(b); }).ToArray();
            var missing = ids.Where(_ => random.Next(5) == 0).ToHashSet();
            bool wired = random.Next(4) == 0;
            var calls = new List<string>();
            try
            {
                int count = GhParameterReferencePolicy.Apply(wired, ids, id => !missing.Contains(id),
                    () => calls.Add("write"), () => calls.Add("generation"), () => calls.Add("enable"), () => calls.Add("solve"));
                Assert.False(wired); Assert.Empty(missing); Assert.Equal(ids.Length, count);
                Assert.Equal(new[] { "write", "generation", "enable", "solve" }, calls);
            }
            catch (OperationRefusalException)
            {
                Assert.True(wired || missing.Count > 0); Assert.Empty(calls);
            }
        }
    }

    [Fact]
    public void Preview_SeededVisibilityPreservesHiddenUnlessExplicitlyRequested()
    {
        var random = new Random(160617);
        for (int trial = 0; trial < 300; trial++)
        {
            bool hidden = random.Next(2) == 0, capable = random.Next(2) == 0, locked = random.Next(2) == 0;
            bool? show = new bool?[] { null, false, true }[random.Next(3)];
            bool after = GhPreviewPolicy.HiddenAfterPreparation(hidden, capable, show);
            Assert.Equal(hidden && !(capable && show == true), after);
            Assert.Equal(capable && !after && !locked, GhPreviewPolicy.CanFrame(capable, after, locked));
        }
    }

    [Fact]
    public void Capture_RefusesInactiveOrAbsentBoundDocument()
    {
        GhPreviewPolicy.RequireActiveDocument(12, 12);
        foreach (uint? active in new uint?[] { null, 13 })
        {
            var ex = Assert.Throws<OperationRefusalException>(() => GhPreviewPolicy.RequireActiveDocument(12, active));
            Assert.Equal("gh_preview_document_inactive", ex.Code);
        }
    }

    [Fact]
    public void HostWiring_RegistersReferencesAndNewPreviewVersion()
    {
        string preview = File.ReadAllText(RepoLayout.Resolve("Grasshopper/Operations/GhPreviewPreparationOperations.cs"));
        Assert.Contains("\"gh_prepare_preview\", \"1.2.0\"", preview);
        Assert.Contains("HiddenPreviewCount", preview);
        string groups = File.ReadAllText(RepoLayout.Resolve("Grasshopper/Operations/GhOperations.cs"));
        Assert.Contains("new GhParameterReferenceOperations()", groups);
    }
}
