// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using GH_IO.Serialization;
using Grasshopper.Kernel;
using System;
using System.IO;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>Exports the resolved definition without saving/rebinding the user's original file.</summary>
    sealed class GhNativeSnapshotOperations : OperationGroup<GhOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.GhDocument;
        const int MaxSnapshotBytes = 64 * 1024 * 1024;
        public sealed class Parameters { public string Path { get; set; } = ""; }
        public sealed class Result
        {
            public Guid DocumentId { get; set; }
            public bool SourceModified { get; set; }
            public bool SourceEnabled { get; set; }
            public int ObjectCount { get; set; }
            public long ByteLength { get; set; }
            public string ContentHash { get; set; } = "";
            public string Format { get; set; } = "gh";
        }
        protected override void Register()
        {
            Add<Parameters, Result>("gh_export_snapshot", "1.0.0", OperationMutability.ReadOnly, (context, parameters) =>
            {
                context.ThrowIfCancelled();
                var document = context.Document;
                if (document.SolutionDepth != 0 || document.SolutionState == GH_ProcessStep.Process)
                    throw new InvalidOperationException("The definition is solving; export a snapshot after it is idle.");
                string path = DocumentLifecyclePolicy.RequireAbsolutePath(parameters.Path, nameof(parameters.Path));
                if (!string.Equals(System.IO.Path.GetExtension(path), ".gh", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("A native definition snapshot requires a .gh output.");
                if (File.Exists(path)) throw new IOException("Snapshot export never overwrites an existing file.");
                var id = document.DocumentID;
                string sourcePath = document.FilePath;
                bool modified = document.IsModified, enabled = document.Enabled;
                int count = document.ObjectCount;
                var archive = new GH_Archive();
                if (!archive.AppendObject(document, "Definition")) throw new InvalidOperationException("The definition could not be serialized.");
                byte[] bytes = archive.Serialize_Binary();
                context.ThrowIfCancelled();
                if (document.DocumentID != id || document.FilePath != sourcePath || document.IsModified != modified || document.Enabled != enabled || document.ObjectCount != count)
                    throw new InvalidOperationException("The source changed during snapshot serialization; no snapshot was published.");
                var receipt = NativeSnapshotFile.WriteNew(path, bytes, MaxSnapshotBytes, context.Cancellation);
                return new Result { DocumentId = id, SourceModified = modified, SourceEnabled = enabled, ObjectCount = count, ByteLength = receipt.ByteLength, ContentHash = receipt.ContentHash };
            });
        }
    }
}
