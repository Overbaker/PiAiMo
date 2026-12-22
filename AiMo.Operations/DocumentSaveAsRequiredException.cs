// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Operations
{
    // Internal marker: emitted only by the first-save precondition, before SaveTo.
    internal sealed class DocumentSaveAsRequiredException : InvalidOperationException
    {
        internal DocumentSaveAsRequiredException(string message) : base(message) { }
    }
}
