// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using AiMo.Grasshopper.Pipeline;
using Grasshopper;
using Grasshopper.Kernel;
using System;

namespace AiMo.Grasshopper.Operations
{
    sealed class GhHostDocumentOperations : OperationGroup<GhOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.Host;
        public sealed class Result
        {
            public Guid DocumentId { get; set; }
            public Guid RhinoDocumentId { get; set; }
            public string Name { get; set; } = "";
        }
        protected override void Register()
        {
            Add<GhDocumentCanvasOperations.CreateDocumentParameters, Result>("gh_create_document", "1.1.0", OperationMutability.Mutating, (context, parameters) =>
            {
                var rhino = context.RhinoDocument;
                var document = new GH_Document();
                GhDocumentAssociations.Created(document, rhino);
                Instances.DocumentServer.AddDocument(document);
                GhDocumentActivation.ActivateNewDocument(document);
                return new Result { DocumentId = document.DocumentID, RhinoDocumentId = GhDocumentAssociations.Observe(document).RhinoDocumentId, Name = document.DisplayName ?? "" };
            });

            // Open a saved definition from a device path when Grasshopper has no definition open yet
            // (design-workflow 8.4): gh_open_document is GhDocument-scoped and so needs an open definition to run on.
            // Same open, identity and registration rules as gh_open_document; the Connector binds only paths its own
            // hosts reported as saved documents. Returns the opened definition's id, never a "current" document.
            Add<GhDocumentLifecycleOperations.OpenParameters, GhDocumentLifecycleOperations.GhDocumentResult>(
                "gh_open_document_path", "1.0.0", OperationMutability.Mutating,
                (context, parameters) => GhDocumentLifecycleOperations.OpenFromPath(parameters.Path));
        }
    }
}
