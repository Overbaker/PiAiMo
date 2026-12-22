// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Execution;

namespace AiMo.Common.Targeting
{
    /// <summary>Validate every identity dimension, then derive the selector only from the frozen session.</summary>
    public static class SessionTargetPolicy
    {
        public static bool TryNormalize(
            TargetKind sessionKind, TargetScope sessionScope, SkillRunTargetInfo frozen,
            ExecutionRequest request, out SkillRunTargetSelector normalized, out string detail)
        {
            normalized = new SkillRunTargetSelector();
            detail = "";
            if (frozen == null || request == null || request.Target == null)
            {
                detail = "Session target and execution target are required.";
                return false;
            }
            SkillRunTargetSelector target = request.Target;
            if (request.Scope != sessionScope) detail = "Scope";
            else if (target.Kind != sessionKind) detail = "Kind";
            else if (target.RhinoDocumentId != frozen.RhinoDocumentId) detail = "RhinoDocumentId";
            else if (target.DocumentId != frozen.DocumentId) detail = "DocumentId";
            else if (target.InstanceId != frozen.InstanceId) detail = "InstanceId";
            if (detail.Length > 0)
            {
                detail = "Execution target differs from the frozen session: " + detail + ".";
                return false;
            }
            normalized = new SkillRunTargetSelector
            {
                Kind = sessionKind,
                RhinoDocumentId = frozen.RhinoDocumentId,
                DocumentId = frozen.DocumentId,
                InstanceId = frozen.InstanceId,
                DocumentName = frozen.DocumentName,
                ComponentName = frozen.ComponentName,
            };
            return true;
        }
    }
}
