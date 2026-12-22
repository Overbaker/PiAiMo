// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Host.Runtime;
using AiMo.TestSupport;
using System.IO;
using Xunit;

namespace AiMo.Concurrency.Tests
{
    public class GhRuntimeIdentityPolicyTests
    {
        [Fact]
        public void DetachedDuplicateCannotEvictOrRemoveOriginalRegistration()
        {
            object document = new object(), runner = new object(), copy = new object(), copyRunner = new object();
            var instance = Guid.NewGuid();
            Assert.False(GhRuntimeIdentityPolicy.SameRegistration(document, runner, instance, copy, copyRunner, instance));
            Assert.False(GhRuntimeIdentityPolicy.RemovesRegistration(document, runner, instance, copy, copyRunner, instance));
            Assert.True(GhRuntimeIdentityPolicy.RemovesRegistration(copy, copyRunner, instance, copy, copyRunner, instance));
            Assert.True(GhRuntimeIdentityPolicy.SameRegistration(document, runner, instance, document, new object(), instance));
            Assert.False(GhRuntimeIdentityPolicy.CanReleaseDocumentLease(copy, new[] { document }));
            Assert.True(GhRuntimeIdentityPolicy.CanReleaseDocumentLease(document, Array.Empty<object>()));
        }
        [Fact]
        public void DuplicateAndAmbiguousDocumentIdsAreRejected()
        {
            var id = Guid.NewGuid();
            Assert.Throws<ArgumentException>(() => GhRuntimeIdentityPolicy.RequireNotOpen(id, new[] { id }));
            GhRuntimeIdentityPolicy.RequireNotOpen(id, new[] { Guid.NewGuid() });
            Assert.Throws<ArgumentException>(() => GhRuntimeIdentityPolicy.RequireUnique(id, new[] { id, id }));
            GhRuntimeIdentityPolicy.RequireUnique(id, new[] { id });
        }
        [Fact]
        public void NativeWiringChecksIdentityBeforeAdditionAndBeforeCapturing()
        {
            var lifecycle = File.ReadAllText(RepoLayout.PathOf(RepoProject.Grasshopper, "Operations", "GhDocumentLifecycleOperations.cs"));
            Assert.Contains("RequireNotOpen(opened.DocumentID", lifecycle);
            Assert.True(lifecycle.IndexOf("RequireNotOpen(opened.DocumentID", StringComparison.Ordinal) < lifecycle.IndexOf("Instances.DocumentServer.AddDocument(opened)", StringComparison.Ordinal));
            Assert.Contains("opened.Dispose()", lifecycle);
            var host = File.ReadAllText(RepoLayout.PathOf(RepoProject.Grasshopper, "Pipeline", "SessionHost.cs"));
            Assert.Contains("GhRuntimeIdentityPolicy.SameRegistration", host);
            Assert.Contains("GhRuntimeIdentityPolicy.RemovesRegistration", host);
            var capture = File.ReadAllText(RepoLayout.PathOf(RepoProject.Grasshopper, "Operations", "GhDocumentCanvasOperations.cs"));
            Assert.Contains("ReferenceEquals(Instances.ActiveCanvas?.Document, context.Document)", capture);
            var prepare = File.ReadAllText(RepoLayout.PathOf(RepoProject.Grasshopper, "Operations", "GhPreviewPreparationOperations.cs"));
            Assert.Contains("OperationMutability.Mutating", prepare);
            Assert.Contains("context.RhinoDocument.Views.ActiveView", prepare);
            Assert.Contains("Instances.DocumentServer.ToArray()", prepare);
        }
    }
}
