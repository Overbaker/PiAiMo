using System;

namespace AiMo.Common.Operations
{
    // Internal marker: emitted only by the first-save precondition, before SaveTo.
    internal sealed class DocumentSaveAsRequiredException : InvalidOperationException
    {
        internal DocumentSaveAsRequiredException(string message) : base(message) { }
    }
}
