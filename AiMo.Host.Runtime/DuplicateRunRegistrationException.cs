// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Execution
{
    /// <summary>An execution frame attempted to reuse a RunId that is still registered.</summary>
    public sealed class DuplicateRunRegistrationException : InvalidOperationException
    {
        public DuplicateRunRegistrationException(Guid runId)
            : base($"RunId {runId} is already registered by an active execution.")
        {
            RunId = runId;
        }

        public Guid RunId { get; }
    }
}
