// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using AiMo.Grasshopper.Pipeline;
using GH_IO.Serialization;
using Grasshopper;
using Grasshopper.Kernel;
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>
    /// Controlled open of one exact definition version (design-workflow 3.5).
    ///
    /// Differs from <c>gh_open_document</c> in the three ways an exact handoff needs:
    /// <list type="bullet">
    /// <item>The file is read **once**; the SHA-256 and length of those bytes must equal the caller's pinned
    /// module version, and the document is deserialized from the same buffer — a same-named or later-changed
    /// file on disk can never be what opens.</item>
    /// <item>Every archived object type is checked against the loaded component server **before**
    /// <c>GH_Document.Read</c>. Read would otherwise show the modal "unrecognized objects" form on the UI
    /// thread (IL of GH 7.38/8.0 <c>InstallMissingObjects</c>) and silently substitute placeholders; here the
    /// open is refused and the missing types are reported.</item>
    /// <item>Archive messages are returned instead of being shown in a dialog.</item>
    /// </list>
    /// Effects are declared Mutating: a document is added to this Grasshopper session and component/plugin
    /// constructors run while it is read. It does not enable solving, attach the canvas, save, or set a file
    /// path (the managed input copy must never become a save target). Native canvas focus stays unavailable:
    /// <c>GH_Canvas.Document</c> schedules a solution (see NATIVE-HANDOFF.md), so the user switches tabs natively.
    /// </summary>
    sealed class GhExactDefinitionOperations : OperationGroup<GhOperationContext>
    {
        const int MaxDefinitionBytes = 64 * 1024 * 1024;
        const int MaxReportedItems = 32;

        protected override TargetScopeSelector Scope => TargetScopeSelector.Host;

        public sealed class Parameters
        {
            /// <summary>Managed input copy of the exact module entry (.gh / .ghx); bound by the Connector.</summary>
            public string Path { get; set; } = "";

            /// <summary><c>sha256:&lt;64 lowercase hex&gt;</c> of the pinned module entry bytes.</summary>
            public string ExpectedContentHash { get; set; } = "";

            public long ExpectedByteLength { get; set; }
        }

        public sealed class Result
        {
            /// <summary>The archived DocumentId. The open is refused while a document with this id is open, so it names this copy.</summary>
            public Guid DocumentId { get; set; }
            public string ContentHash { get; set; } = "";
            public long ByteLength { get; set; }
            public string Format { get; set; } = "";
            public int ObjectCount { get; set; }
            public bool Enabled { get; set; }
            public bool Modified { get; set; }
            public int OpenDocumentCount { get; set; }
            public string[] ArchiveWarnings { get; set; } = Array.Empty<string>();
            /// <summary>Always <c>unavailable</c> until a verified effect-free focus exists.</summary>
            public string CanvasFocus { get; set; } = "unavailable";
            public string Note { get; set; } = "";
        }

        protected override void Register()
        {
            Add<Parameters, Result>("gh_open_exact_definition", "1.0.0", OperationMutability.Mutating, (context, parameters) =>
            {
                context.ThrowIfCancelled();
                string path = DocumentLifecyclePolicy.RequireExistingFile(parameters.Path, nameof(parameters.Path));
                string extension = System.IO.Path.GetExtension(path).ToLowerInvariant();
                if (extension != ".gh" && extension != ".ghx")
                    throw new InvalidOperationException("An exact definition open requires a .gh or .ghx file.");
                string expectedHash = (parameters.ExpectedContentHash ?? "").Trim();
                if (expectedHash.Length != 71 || !expectedHash.StartsWith("sha256:", StringComparison.Ordinal) || expectedHash.Skip(7).Any(c => !Uri.IsHexDigit(c) || char.IsUpper(c)))
                    throw new InvalidOperationException("ExpectedContentHash must be sha256:<64 lowercase hex>.");
                if (parameters.ExpectedByteLength < 1 || parameters.ExpectedByteLength > MaxDefinitionBytes)
                    throw new InvalidOperationException("ExpectedByteLength is outside the supported definition size.");

                // One read; identity and deserialization use the same buffer.
                byte[] bytes;
                using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
                {
                    if (stream.Length != parameters.ExpectedByteLength)
                        throw new InvalidOperationException("The definition file differs from the pinned module version (length).");
                    bytes = new byte[stream.Length];
                    int offset = 0;
                    while (offset < bytes.Length)
                    {
                        int read = stream.Read(bytes, offset, bytes.Length - offset);
                        if (read <= 0) throw new IOException("The definition file ended early.");
                        offset += read;
                    }
                    if (stream.ReadByte() != -1) throw new InvalidOperationException("The definition file grew while it was read.");
                }
                string actualHash;
                using (var sha = SHA256.Create()) actualHash = "sha256:" + string.Concat(sha.ComputeHash(bytes).Select(b => b.ToString("x2")));
                if (!string.Equals(actualHash, expectedHash, StringComparison.Ordinal))
                    throw new InvalidOperationException("The definition file differs from the pinned module version (content hash); nothing was opened.");

                var archive = new GH_Archive();
                bool parsed;
                try
                {
                    parsed = extension == ".ghx"
                        ? archive.Deserialize_Xml(DecodeText(bytes))
                        : archive.Deserialize_Binary(bytes);
                }
                catch (Exception failure) when (!(failure is OutOfMemoryException))
                {
                    throw new InvalidOperationException("The pinned definition is not a readable Grasshopper archive.", failure);
                }
                if (!parsed || archive.GetRootNode == null)
                    throw new InvalidOperationException("The pinned definition is not a readable Grasshopper archive.");
                context.ThrowIfCancelled();

                // Before Read: an unknown type would open a modal form and become a placeholder.
                var missing = new SortedSet<string>(StringComparer.Ordinal);
                foreach (GH_IChunk item in ObjectChunks(archive.GetRootNode))
                {
                    Guid type = GuidOf(item, "GUID");
                    if (type == Guid.Empty || Instances.ComponentServer.IsObjectCached(type)) continue;
                    string name = StringOf(item, "Name");
                    missing.Add(string.IsNullOrEmpty(name) ? type.ToString("D") : name + " {" + type.ToString("D") + "}");
                }
                if (missing.Count > 0)
                    throw new InvalidOperationException(
                        "The definition needs " + missing.Count + " object type(s) that are not loaded in this Grasshopper (missing plugins): "
                        + string.Join(", ", missing.Take(MaxReportedItems)) + (missing.Count > MaxReportedItems ? ", ..." : "") + ". Nothing was opened.");

                var document = new GH_Document();
                bool extracted;
                try { extracted = archive.ExtractObject(document, "Definition"); }
                catch (Exception failure) when (!(failure is OutOfMemoryException))
                {
                    document.Dispose();
                    throw new InvalidOperationException("The pinned definition failed to deserialize; nothing was opened.", failure);
                }
                if (!extracted)
                {
                    document.Dispose();
                    throw new InvalidOperationException("The pinned definition failed to deserialize; nothing was opened.");
                }
                document.DestroyProxySources();

                try
                {
                    AiMo.Host.Runtime.GhRuntimeIdentityPolicy.RequireNotOpen(document.DocumentID,
                        Instances.DocumentServer.ToArray().Select(d => d.DocumentID));
                }
                catch (ArgumentException ex)
                {
                    // Same identity already open: never treat that other (possibly edited) copy as this version.
                    document.Dispose();
                    throw new OperationBindingException(ex.Message, ex);
                }

                GhDocumentAssociations.Created(document, context.RhinoDocument);
                int before = Instances.DocumentServer.DocumentCount;
                Instances.DocumentServer.AddDocument(document);
                if (Instances.DocumentServer.DocumentCount <= before)
                    throw new InvalidOperationException("Grasshopper did not add the definition; its DocumentID " + document.DocumentID + " is already open.");

                string[] warnings = (archive.Messages ?? new List<GH_Message>())
                    .Where(message => message.Type != GH_Message_Type.info)
                    .Select(message => message.Type + ": " + message.Message)
                    .Take(MaxReportedItems)
                    .ToArray();
                return new Result
                {
                    DocumentId = document.DocumentID,
                    ContentHash = actualHash,
                    ByteLength = bytes.LongLength,
                    Format = extension.Substring(1),
                    ObjectCount = document.ObjectCount,
                    Enabled = document.Enabled,
                    Modified = document.IsModified,
                    OpenDocumentCount = Instances.DocumentServer.DocumentCount,
                    ArchiveWarnings = warnings,
                    CanvasFocus = "unavailable",
                    Note = "Opened from the verified bytes without solving or a file path; switch to it in the Grasshopper document list. Capture a snapshot of this document to bind it for publish-return.",
                };
            });
        }

        /// <summary>Every archived object, including cluster internals, so no nested Read can prompt.</summary>
        static IEnumerable<GH_IChunk> ObjectChunks(GH_IChunk node)
        {
            foreach (GH_IChunk child in node.Chunks ?? new List<GH_IChunk>())
            {
                if (child.Name == "Object" && (child.Items ?? new List<GH_IO.Types.GH_Item>()).Any(item => item.Name == "GUID")) yield return child;
                foreach (GH_IChunk nested in ObjectChunks(child)) yield return nested;
            }
        }

        static Guid GuidOf(GH_IChunk node, string name) =>
            (node.Items ?? new List<GH_IO.Types.GH_Item>()).FirstOrDefault(item => item.Name == name && item.Type == GH_IO.Types.GH_Types.gh_guid)?._guid ?? Guid.Empty;

        static string StringOf(GH_IChunk node, string name) =>
            (node.Items ?? new List<GH_IO.Types.GH_Item>()).FirstOrDefault(item => item.Name == name && item.Type == GH_IO.Types.GH_Types.gh_string)?._string ?? "";

        static string DecodeText(byte[] bytes)
        {
            using (var stream = new MemoryStream(bytes))
            using (var reader = new StreamReader(stream, Encoding.UTF8, detectEncodingFromByteOrderMarks: true))
                return reader.ReadToEnd();
        }
    }
}
