// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using Xunit;

namespace AiMo.Common.Tests;

public class GrasshopperDocumentResolutionTests
{
    [Fact]
    public void CodeAndOperationDocumentResolutionAgreeForGeneratedCandidateSets()
    {
        var random = new Random(5498);
        for (int sample = 0; sample < 500; sample++)
        {
            var documents = Enumerable.Range(0, random.Next(0, 8)).Select(i => new GrasshopperDocumentCandidate
            {
                DocumentId = Guid.NewGuid(), DocumentName = "drawing-" + random.Next(0, 3), IsActive = i == 0,
            }).ToList();
            string id = sample % 4 == 0 ? "bad-id" : sample % 4 == 1 && documents.Count > 0
                ? documents[random.Next(documents.Count)].DocumentId.ToString() : "";
            string name = sample % 3 == 0 ? "drawing-1" : sample % 3 == 1 ? "missing-name" : "";
            var documentOnly = GrasshopperTargetSelector.ResolveDocument(documents, id, name);
            var code = GrasshopperTargetSelector.Resolve(documents, Array.Empty<GrasshopperControllerCandidate>(), "", id, name);
            Assert.Equal(documentOnly.StatusCode, code.StatusCode);
            Assert.Equal(documentOnly.SelectedDocumentId, code.SelectedDocumentId);
            if (code.StatusCode != ControlPipeProtocol.StatusReady) Assert.Equal(documentOnly.Detail, code.Detail);
            Assert.False(documentOnly.CreateWorkController); // discovery itself never requests a component.
        }
    }

    [Fact]
    public void AmbiguousDocumentsAreDistinguishedFromMissingAndAllCandidatesAreReported()
    {
        var a = new GrasshopperDocumentCandidate { DocumentId = Guid.NewGuid(), DocumentName = "same", IsActive = true };
        var b = new GrasshopperDocumentCandidate { DocumentId = Guid.NewGuid(), DocumentName = "SAME" };
        var candidates = new[] { a, b };
        var ambiguous = GrasshopperTargetSelector.ResolveDocument(candidates, "", "same");
        Assert.Equal(ControlPipeProtocol.StatusAmbiguousTargetDocumentName, ambiguous.StatusCode);
        Assert.Contains(a.DocumentId.ToString(), ambiguous.Detail);
        Assert.Contains(b.DocumentId.ToString(), ambiguous.Detail);
        Assert.Equal(ControlPipeProtocol.StatusMultipleAiMoGHRegistered,
            GrasshopperTargetSelector.ResolveDocument(candidates, "", "").StatusCode);
        Assert.Equal(ControlPipeProtocol.StatusTargetDocumentNotFound,
            GrasshopperTargetSelector.ResolveDocument(candidates, Guid.NewGuid().ToString(), "").StatusCode);
    }

    [Fact]
    public void StaleControllerRegistrationCannotInventAnOpenDocument()
    {
        var stale = new GrasshopperControllerCandidate { InstanceId = Guid.NewGuid(), DocumentId = Guid.NewGuid() };
        var result = GrasshopperTargetSelector.Resolve(Array.Empty<GrasshopperDocumentCandidate>(),
            new[] { stale }, stale.InstanceId.ToString(), "", "");
        Assert.Equal(ControlPipeProtocol.StatusTargetDocumentNotFound, result.StatusCode);
        Assert.Equal(Guid.Empty, result.SelectedDocumentId);
    }
}
