// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Runtime.CompilerServices;

namespace AiMo.Common.Targeting
{
    /// <summary>Runtime object identity prevents reopened files inheriting an old association.</summary>
    public sealed class DocumentAssociationStore
    {
        public sealed class Association
        {
            public Guid RhinoDocumentId { get; }
            public string Source { get; }
            public Association(Guid documentId, string source) { RhinoDocumentId = documentId; Source = source; }
        }
        readonly ConditionalWeakTable<object, Association> entries = new ConditionalWeakTable<object, Association>();
        public Association? Get(object document) => entries.TryGetValue(document, out var value) ? value : null;
        public Association Capture(object document, Guid rhinoDocumentId, string source)
        {
            if (rhinoDocumentId == Guid.Empty) throw new ArgumentException("An observed document identity is required.", nameof(rhinoDocumentId));
            return entries.GetValue(document, _ => new Association(rhinoDocumentId, source));
        }
        public void Forget(object document) => entries.Remove(document);
        public static void RequirePersistence(bool supported, bool rhinoSaved, bool ghSaved, bool clean, bool activeMatches)
        {
            if (!supported) throw new NotSupportedException("This Rhino version cannot verify persistent association; runtime association remains available.");
            if (!rhinoSaved || !ghSaved || !clean) throw new InvalidOperationException("Save both documents before requesting persistent association.");
            if (!activeMatches) throw new InvalidOperationException("Activate the explicitly selected Rhino document before persistent association.");
        }
    }
}
