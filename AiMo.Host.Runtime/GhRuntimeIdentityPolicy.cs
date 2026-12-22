// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Host.Runtime
{
    /// <summary>Persisted GH IDs never authorize replacement of a different live object.</summary>
    public static class GhRuntimeIdentityPolicy
    {
        public static bool SameRegistration(object document, object runner, Guid instanceId,
            object incomingDocument, object incomingRunner, Guid incomingInstanceId) =>
            ReferenceEquals(runner, incomingRunner) ||
            (ReferenceEquals(document, incomingDocument) && instanceId == incomingInstanceId);

        public static bool RemovesRegistration(object document, object runner, Guid instanceId,
            object removedDocument, object removedRunner, Guid removedInstanceId) =>
            removedRunner != null ? ReferenceEquals(runner, removedRunner) :
            removedDocument != null && ReferenceEquals(document, removedDocument) && instanceId == removedInstanceId;

        public static void RequireNotOpen(Guid incomingId, IEnumerable<Guid> openIds)
        {
            if (openIds.Contains(incomingId))
                throw new ArgumentException("That Grasshopper DocumentID is already open. Select the existing document; use gh_prepare_preview to display it instead of reopening the saved file.");
        }

        public static bool CanReleaseDocumentLease(object removedDocument, IEnumerable<object> remainingDocuments) =>
            !remainingDocuments.Any(document => !ReferenceEquals(document, removedDocument));

        public static void RequireUnique(Guid documentId, IEnumerable<Guid> openIds)
        {
            if (openIds.Count(id => id == documentId) != 1)
                throw new ArgumentException("Grasshopper document identity is absent or ambiguous. Resolve duplicate open definitions before execution.");
        }
    }
}
