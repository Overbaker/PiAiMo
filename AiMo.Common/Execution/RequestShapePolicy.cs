// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 请求形状的互斥规则:代码 lane 与 operation lane 用同一个 DTO,但**字段面互斥**。
    /// 不挡住混填,就会出现「带着代码的 operation 请求」这种谁都不知道该怎么执行的东西 ——
    /// 而它会一路走到执行侧才炸,那时目标 lease 已经被占住了。
    ///
    /// 纯逻辑、单一来源,CLI 与两个插件共用。
    /// </summary>
    public static class RequestShapePolicy
    {
        public static bool IsWellFormed(
            ExecutionKind kind, string operationName, string operationVersion,
            bool hasParameters, string fullCode, out string reason)
        {
            bool hasCode = !string.IsNullOrWhiteSpace(fullCode);
            bool hasName = !string.IsNullOrWhiteSpace(operationName);
            bool hasVersion = !string.IsNullOrWhiteSpace(operationVersion);

            if (kind == ExecutionKind.Operation)
            {
                if (hasCode) { reason = "An operation request must not carry FullCode."; return false; }
                if (!hasName) { reason = "An operation request requires OperationName."; return false; }
                if (!hasVersion) { reason = "An operation request requires an exact OperationVersion."; return false; }
                if (!hasParameters) { reason = "An operation request requires a Parameters object (use {} for none)."; return false; }
                reason = "";
                return true;
            }

            if (hasName || hasVersion || hasParameters)
            {
                reason = "A code request must not carry OperationName/OperationVersion/Parameters.";
                return false;
            }
            reason = "";
            return true;
        }

        /// <summary>
        /// 选择器里的字段必须属于 <paramref name="kind"/> 那一族(缺陷 11.2)。
        ///
        /// `SessionRequestFor` 按 kind 二选一取文档选择器 —— Rhino 取 `RhinoDocumentId` ——
        /// 于是调用方在 Rhino 请求里填的 `DocumentId`(那是 GH 画布文档字段)连同它表达的意图
        /// 一起消失,**而且不报错**。调用方以为自己指定了目标,实际上执行落在别处。
        ///
        /// **反过来不成立,别写成"另一族字段非空即违规"**:GH 请求同时带 `RhinoDocumentId`
        /// 是正常的 —— GH 会话回的 `TargetInfo` 本就同时带宿主 Rhino 文档与画布文档。
        /// 真正无处安放的只有 Rhino 侧的 `DocumentId` 与 `InstanceId`。
        ///
        /// `InstanceId` 那一半在**带 handle 时**已由 4.7 挡住(Rhino handle 的组件段恒为 `-`),
        /// 但那条检查只在 `TargetRef` 非空时才跑 —— 不带 handle 的 Rhino 请求填了 `InstanceId`
        /// 同样被静默丢弃。故这里一并挡住,不区分带不带 handle。
        /// </summary>
        public static bool SelectorMatchesKind(
            Targeting.TargetKind kind, System.Guid documentId, System.Guid instanceId, out string reason)
        {
            if (kind == Targeting.TargetKind.Rhino)
            {
                if (documentId != System.Guid.Empty)
                {
                    reason = "A Rhino request must not carry Target.DocumentId "
                        + "(that field selects a Grasshopper canvas); use Target.RhinoDocumentId.";
                    return false;
                }
                if (instanceId != System.Guid.Empty)
                {
                    reason = "A Rhino request must not carry Target.InstanceId "
                        + "(that field selects a Grasshopper component).";
                    return false;
                }
            }

            reason = "";
            return true;
        }

        /// <summary>
        /// 会话身份:`AgentId` 非空是**恢复能力的前提**,不是可选的礼貌。
        ///
        /// 两个宿主都只在 `AgentId` 非空时写绑定,而 handle 是在会话建成后**无条件**盖上去的 ——
        /// 于是空 agent 的调用方会拿到一个语法合法、却永远 resume 不了的 handle,
        /// 并且要到 resume 失败那一刻才发现。
        ///
        /// 反过来也不能简单放开门槛去掉宿主那个判空:绑定按 `AgentId` 做作用域校验,
        /// 空 agent 的绑定会被**任何**同样不带 agent 的调用方 resume,那是安全退化。
        ///
        /// 两条路都不通,所以**在建会话之前就拒绝**。
        /// </summary>
        public static bool HasSessionIdentity(string agentId, out string reason)
        {
            if (string.IsNullOrWhiteSpace(agentId))
            {
                reason = "A request requires a stable non-empty AgentId; " +
                    "without it the session cannot be bound and its target handle could never resume.";
                return false;
            }
            reason = "";
            return true;
        }
    }
}
