// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using AiMo.Common.Operations;

namespace AiMo.Host.Runtime
{
    /// <summary>Preflight all references before writing; preserve ordering and duplicate references.</summary>
    public static class GhParameterReferencePolicy
    {
        public static string[] MissingReferenceMessages(Guid[] ids, Func<Guid, bool> exists) =>
            ids.Distinct().Where(id => !exists(id))
                .Select(id => $"Missing Rhino object reference {id} in the bound document.").ToArray();

        public static int Apply(bool hasSource, Guid[] ids, Func<Guid, bool> exists,
            Action write, Action advanceGeneration, Action enable, Action solve)
        {
            if (hasSource)
                throw new OperationRefusalException("parameter_has_source", "The input has wired sources; disconnect them before assigning references.");
            if (ids.Length == 0) return 0;
            var missing = ids.Where(id => !exists(id)).Distinct().ToArray();
            if (missing.Length != 0)
                throw new OperationRefusalException("reference_objects_missing", "Objects missing from the bound Rhino document: " + string.Join(", ", missing));
            write();
            // Record the mutation even if a subsequent solution fails.
            advanceGeneration();
            enable();
            solve();
            return ids.Length;
        }
    }
}
