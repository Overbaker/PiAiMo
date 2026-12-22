// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Operations
{
    // Internal marker: emitted only by DocumentLifecyclePolicy.RequireExactGeneration, which read-only
    // document exports call before touching the document. OperationHost maps it to TargetGenerationMismatch.
    internal sealed class TargetGenerationMismatchException : InvalidOperationException
    {
        internal TargetGenerationMismatchException(string message) : base(message) { }
    }
}
