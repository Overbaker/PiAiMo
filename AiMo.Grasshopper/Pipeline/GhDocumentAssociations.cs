// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Targeting;
using Grasshopper;
using Grasshopper.Kernel;
using Rhino;

namespace AiMo.Grasshopper.Pipeline
{
    /// <summary>All calls are on the GH UI thread; observing a relationship never grants Bake authority.</summary>
    static class GhDocumentAssociations
    {
        static readonly DocumentAssociationStore Store = new DocumentAssociationStore();
        static bool started;
        public static void Start()
        {
            if (started || Instances.DocumentServer == null) return;
            started = true;
            Instances.DocumentServer.DocumentAdded += Added;
            Instances.DocumentServer.DocumentRemoved += (server, document) => Store.Forget(document);
        }
        static void Added(GH_DocumentServer server, GH_Document document)
        {
            // This event records creation/opening origin, never a later window focus.
            if (Store.Get(document) != null) return;
            var association = Observe(document);
            if (association != null) return;
            var source = new GhRhinoDocumentSource();
            var id = source.CaptureSessionTargetDocument(out _);
            if (id != Guid.Empty) Store.Capture(document, id, "runtime");
        }
        public static void Created(GH_Document document, RhinoDoc rhino)
        {
            if (rhino == null) throw new InvalidOperationException("Creating GH requires an explicit originating Rhino document.");
            Store.Capture(document, RhinoDocumentIdentityMap.Shared.IdFor(rhino.RuntimeSerialNumber), "creation");
        }
        public static DocumentAssociationStore.Association Observe(GH_Document document)
        {
            if (document == null) return null;
            var existing = Store.Get(document);
            if (existing != null) return existing;
#if NET8_0_OR_GREATER
            var rhino = document.RhinoDocument;
            if (rhino != null)
                return Store.Capture(document, RhinoDocumentIdentityMap.Shared.IdFor(rhino.RuntimeSerialNumber), "native");
#endif
            return null;
        }
        public static RhinoDoc Resolve(GH_Document document)
        {
            var association = Observe(document);
            return association == null ? null : new GhRhinoDocumentSource().Find(association.RhinoDocumentId);
        }
        public static DocumentAssociationStore.Association Associate(GH_Document document, RhinoDoc rhino, bool persist)
        {
            if (document == null || rhino == null) throw new InvalidOperationException("Both exact documents are required.");
            var id = RhinoDocumentIdentityMap.Shared.IdFor(rhino.RuntimeSerialNumber);
            if (new GhRhinoDocumentSource().Find(id) == null) throw new InvalidOperationException("The Rhino document has closed.");
            if (persist)
            {
#if NET8_0_OR_GREATER
                new GhRhinoDocumentSource().CaptureSessionTargetDocument(out var active);
                DocumentAssociationStore.RequirePersistence(true, !string.IsNullOrEmpty(rhino.Path), document.IsFilePathDefined, !document.IsModified && !rhino.Modified, active?.RuntimeSerialNumber == rhino.RuntimeSerialNumber);
                document.AssociateWithRhinoDocument();
                if (document.RhinoDocument?.RuntimeSerialNumber != rhino.RuntimeSerialNumber)
                    throw new InvalidOperationException("Native association did not verify the selected Rhino document.");
                if (!new GH_DocumentIO(document).SaveQuiet(document.FilePath)) throw new InvalidOperationException("Could not save the GH association.");
                if (!rhino.WriteFile(rhino.Path, new Rhino.FileIO.FileWriteOptions { SuppressDialogBoxes = true })) throw new InvalidOperationException("Could not save the Rhino association.");
                document.IsModified = false;
#else
                DocumentAssociationStore.RequirePersistence(false, false, false, false, false);
#endif
            }
            Store.Forget(document);
            return Store.Capture(document, id, persist ? "native" : "runtime");
        }
    }
}
