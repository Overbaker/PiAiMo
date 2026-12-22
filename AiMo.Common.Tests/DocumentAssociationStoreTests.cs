// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Targeting;
using Xunit;

namespace AiMo.Common.Tests;
public class DocumentAssociationStoreTests
{
    [Fact]
    public void Persistence_requires_supported_saved_clean_and_exact_active_documents()
    {
        DocumentAssociationStore.RequirePersistence(true, true, true, true, true);
        Assert.Throws<NotSupportedException>(() => DocumentAssociationStore.RequirePersistence(false, true, true, true, true));
        Assert.Throws<InvalidOperationException>(() => DocumentAssociationStore.RequirePersistence(true, false, true, true, true));
        Assert.Throws<InvalidOperationException>(() => DocumentAssociationStore.RequirePersistence(true, true, false, true, true));
        Assert.Throws<InvalidOperationException>(() => DocumentAssociationStore.RequirePersistence(true, true, true, false, true));
        Assert.Throws<InvalidOperationException>(() => DocumentAssociationStore.RequirePersistence(true, true, true, true, false));
    }
    [Fact]
    public void Capture_preserves_origin_across_focus_changes_and_reopen_gets_a_new_identity()
    {
        var store = new DocumentAssociationStore(); var gh = new object(); var a = Guid.NewGuid(); var b = Guid.NewGuid();
        Assert.Null(store.Get(gh));
        store.Capture(gh, a, "creation"); store.Capture(gh, b, "native");
        Assert.Equal(a, store.Get(gh)!.RhinoDocumentId);
        Assert.Equal("creation", store.Get(gh)!.Source);
        var otherGh = new object(); store.Capture(otherGh, a, "creation");
        Assert.Equal(a, store.Get(otherGh)!.RhinoDocumentId);
        store.Forget(gh); Assert.Null(store.Get(gh));
        store.Capture(gh, b, "runtime"); Assert.Equal(b, store.Get(gh)!.RhinoDocumentId);
        Assert.Null(store.Get(new object()));
        Assert.Throws<ArgumentException>(() => store.Capture(gh, Guid.Empty, "native"));
    }
}
