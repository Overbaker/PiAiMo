// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Collections.ObjectModel;
using System;
using System.Collections.Generic;
using System.IO;
using Newtonsoft.Json;

namespace AiMo.Common.Transport
{
    /// <summary>
    /// 控制管道 v2 协议(JSON 帧)。**不双读旧格式**:旧的 <c>CreateSession[Ex|Ex2]:...</c> 冒号/base64 帧、
    /// 非 JSON 对象、V≠2、未知动词、重复键、含注释/尾逗号的畸形帧一律拒绝。
    /// </summary>
    public static class ControlPipeProtocol
    {
        public const int Version = 3;


        // 根动词集刻意保持小。**执行不在这里** —— ExecuteV2 只存在于已分配的会话管道上
        // (ExecutionPipeMessageKind.Execute),控制根上再放一个同名动词是重复语义,已删除。
        // 全部已注册的 typed operation 一律经 ExecuteV2 + OperationCatalog 承载,不为任何工具新增根动词。
        public const string CreateSessionVerb = "CreateSession";
        public const string ResumeSessionVerb = "ResumeSession";
        public const string StatusVerb = "Status";
        public const string CancelRunVerb = "CancelRun";

        /// <summary>
        /// Control-plane capability schema of one lane (host-integration 12.1 / audit I3). Answers from the per-process
        /// <see cref="Operations.CapabilityRegistry"/> without a session, a target or the UI thread, so a Grasshopper-only
        /// caller no longer needs the Rhino-registered <c>describe_capabilities</c> operation (kept as a compatibility alias).
        /// </summary>
        public const string DescribeLaneVerb = "DescribeLane";

        // 响应种类
        public const string StatusKind = "Status";
        public const string ErrorKind = "Error";

        // 状态/错误码(沿用旧集合,供三端一致引用)
        public const string StatusReady = "Ready";
        public const string StatusControlPipeUnavailable = "ControlPipeUnavailable";
        public const string StatusControlPipeBusy = "ControlPipeBusy";
        public const string StatusNoAiMoGHRegistered = "NoAiMoGHRegistered";
        public const string StatusNoAiMoGHRegisteredInDocument = "NoAiMoGHRegisteredInDocument";
        public const string StatusMultipleAiMoGHRegistered = "MultipleAiMoGHRegistered";
        public const string StatusMultipleAiMoGHRegisteredInDocument = "MultipleAiMoGHRegisteredInDocument";
        public const string StatusTargetAiMoGHNotFound = "TargetAiMoGHNotFound";
        public const string StatusTargetAiMoGHBusy = "TargetAiMoGHBusy";
        public const string StatusDuplicateTargetInstanceAcrossDocuments = "DuplicateTargetInstanceAcrossDocuments";
        public const string StatusInvalidTargetInstanceId = "InvalidTargetInstanceId";
        public const string StatusInvalidTargetDocumentId = "InvalidTargetDocumentId";
        public const string StatusTargetDocumentNotFound = "TargetDocumentNotFound";
        public const string StatusAmbiguousTargetDocumentName = "AmbiguousTargetDocumentName";
        public const string StatusInvalidComponentGuid = "InvalidComponentGuid";
        public const string StatusComponentCreationFailed = "ComponentCreationFailed";
        public const string StatusSessionAllocationFailed = "SessionAllocationFailed";
        public const string StatusUnknownRequest = "UnknownRequest";
        public const string StatusUnauthorizedClient = "UnauthorizedClient";

        /// <summary><c>DescribeLane</c> named a lane that is not registered in this process (not loaded, or failed to describe).</summary>
        public const string StatusLaneNotRegistered = "LaneNotRegistered";

        /// <summary>
        /// handle 形式合法、实例也在,但它指的绑定/文档/组件已经不在了。
        ///
        /// 归到这里而不是 <see cref="StatusTargetDocumentNotFound"/>:后者说的是"你指名的文档没找到",
        /// 调用方会去核对自己的文档 id;而 handle 失效要它做的是**重新发现并重建会话**。
        /// 三种成因(从未存在 / 被 LRU 淘汰 / 8hex 前缀歧义)对调用方的处置相同,故合并。
        /// </summary>
        public const string StatusTargetHandleExpired = "TargetHandleExpired";

        /// <summary>resume 成功,但活体元数据与 handle 描述的目标不符。</summary>
        public const string StatusTargetChanged = "TargetChanged";

        /// <summary>
        /// 根动词全集。**每一个都必须有服务端处理分支**,守卫会断言一一对应。
        ///
        /// 用只读集合而非 <c>static readonly string[]</c>:后者只锁住引用,**元素仍可被任意调用方改写**,
        /// 而这是全进程共享的动词表 —— 改一个元素就等于悄悄换掉了协议。
        /// </summary>
        public static IReadOnlyList<string> KnownVerbs { get; } = new ReadOnlyCollection<string>(new[]
        {
            CreateSessionVerb, ResumeSessionVerb, StatusVerb, CancelRunVerb, DescribeLaneVerb,
        });

        public static bool IsKnownVerb(string verb)
        {
            for (int i = 0; i < KnownVerbs.Count; i++)
            {
                if (KnownVerbs[i] == verb) return true;
            }
            return false;
        }

        public static string BuildCreateSessionRequest(
            Guid targetInstanceId,
            Guid targetDocumentId,
            string targetDocumentName = "",
            Guid runId = default,
            string agentId = "",
            string conversationId = "",
            Targeting.TargetScope scope = Targeting.TargetScope.RhinoDocument,
            Guid targetRhinoDocumentId = default)
        {
            return ControlJson.Serialize(new ControlRequestFrame
            {
                V = Version,
                Verb = CreateSessionVerb,
                TargetInstanceId = targetInstanceId,
                TargetDocumentId = targetDocumentId,
                TargetDocumentName = targetDocumentName ?? "",
                TargetRhinoDocumentId = targetRhinoDocumentId,
                RunId = runId,
                AgentId = agentId ?? "",
                ConversationId = conversationId ?? "",
                Scope = scope,
            });
        }

        public static string BuildStatusRequest(
            Guid targetInstanceId,
            Guid targetDocumentId,
            string targetDocumentName = "")
        {
            return ControlJson.Serialize(new ControlRequestFrame
            {
                V = Version,
                Verb = StatusVerb,
                TargetInstanceId = targetInstanceId,
                TargetDocumentId = targetDocumentId,
                TargetDocumentName = targetDocumentName ?? "",
            });
        }

        public static string BuildDescribeLaneRequest(string lane)
        {
            return ControlJson.Serialize(new ControlRequestFrame { V = Version, Verb = DescribeLaneVerb, Lane = lane ?? "" });
        }

        /// <summary>
        /// Host-side answer to <c>DescribeLane</c>: the registered catalog of <paramref name="lane"/> as a Ready status
        /// frame, or an error frame with <see cref="StatusLaneNotRegistered"/>. Shared by both host endpoints so neither
        /// grows its own copy.
        /// </summary>
        public static string BuildDescribeLaneResponse(string? lane)
        {
            Operations.CapabilityCatalog? catalog = string.IsNullOrEmpty(lane) ? null : Operations.CapabilityRegistry.DescribeLane(lane!);
            if (catalog == null) return BuildErrorResponse(StatusLaneNotRegistered, lane ?? "");
            return ControlJson.Serialize(new ControlResponseFrame { V = Version, Kind = StatusKind, Code = StatusReady, Catalog = catalog });
        }

        public static bool TryParseDescribeLaneResponse(string response, out Operations.CapabilityCatalog? catalog)
        {
            catalog = null;
            if (!TryDeserializeStrict(response, out ControlResponseFrame? frame) || frame == null) return false;
            if (frame.V != Version || frame.Kind != StatusKind || frame.Code != StatusReady || frame.Catalog == null) return false;
            catalog = frame.Catalog;
            return true;
        }

        public static string BuildCancelRunRequest(Guid runId)
        {
            return ControlJson.Serialize(new ControlRequestFrame { V = Version, Verb = CancelRunVerb, RunId = runId });
        }

        public static string BuildResumeSessionRequest(string controlSessionId, string agentId)
        {
            return ControlJson.Serialize(new ControlRequestFrame
            {
                V = Version,
                Verb = ResumeSessionVerb,
                ControlSessionId = controlSessionId ?? "",
                AgentId = agentId ?? "",
            });
        }

        public static bool TryParseRequest(string rawRequest, out ControlRequestFrame frame)
        {
            frame = new ControlRequestFrame();
            if (!TryDeserializeStrict(rawRequest, out ControlRequestFrame? parsed) || parsed == null)
            {
                return false;
            }
            if (parsed.V != Version || !IsKnownVerb(parsed.Verb))
            {
                return false;
            }
            frame = parsed;
            return true;
        }

        /// <summary>CreateSession / ResumeSession 成功响应:会话 id、管道名与目标元数据都是独立字段。</summary>
        public static string BuildSessionResponse(
            string sessionPipeName, Targeting.SkillRunTargetInfo? targetInfo, string controlSessionId)
        {
            if (string.IsNullOrEmpty(controlSessionId))
            {
                // s 段是定向到一次控制会话的唯一身份；发一个空值的 Ready 响应只会制造不可用 handle。
                throw new ArgumentException("A successful session response needs a control session id.", nameof(controlSessionId));
            }

            return ControlJson.Serialize(new ControlResponseFrame
            {
                V = Version,
                Kind = StatusKind,
                Code = StatusReady,
                ControlSessionId = controlSessionId,
                SessionPipeName = sessionPipeName ?? "",
                TargetInfo = targetInfo,
            });
        }

        /// <summary>解析 CreateSession / ResumeSession 响应。非 Ready、缺会话 id 或缺管道名均视为失败。</summary>
        public static bool TryParseSessionResponse(
            string response, out string sessionPipeName, out Targeting.SkillRunTargetInfo? targetInfo,
            out string controlSessionId)
        {
            sessionPipeName = "";
            targetInfo = null;
            controlSessionId = "";
            ControlResponseFrame? frame = ControlJson.Deserialize<ControlResponseFrame>(response);
            if (frame == null || frame.V != Version || frame.Kind != StatusKind
                || string.IsNullOrEmpty(frame.SessionPipeName)
                || string.IsNullOrEmpty(frame.ControlSessionId))
            {
                return false;
            }
            sessionPipeName = frame.SessionPipeName;
            targetInfo = frame.TargetInfo;
            controlSessionId = frame.ControlSessionId;
            return true;
        }

        /// <summary>CancelRun 响应:受理与否都是 Status 帧,码为 CancelAccepted / RunNotFound。</summary>
        public static string BuildCancelResponse(bool accepted, string detail = "")
        {
            return BuildStatusResponse(
                accepted ? Execution.SkillErrorCodes.CancelAccepted : Execution.SkillErrorCodes.RunNotFound,
                detail);
        }

        public static string BuildStatusResponse(string code, string detail = "")
        {
            return ControlJson.Serialize(new ControlResponseFrame { V = Version, Kind = StatusKind, Code = code ?? "", Detail = detail ?? "" });
        }

        /// <summary>
        /// 带本实例自述的 `Status` 响应。发现流程只用这一条就能把管道名对应到具体进程 ——
        /// 不必再为"你是谁"另加一个动词。
        /// </summary>
        public static string BuildStatusResponse(string code, string detail, Router.HostInstanceDescriptor instance)
        {
            return ControlJson.Serialize(new ControlResponseFrame
            {
                V = Version,
                Kind = StatusKind,
                Code = code ?? "",
                Detail = detail ?? "",
                Instance = instance,
            });
        }

        /// <summary>
        /// 给一份已成型的 `Status` 响应补上本实例自述。
        ///
        /// 让宿主侧继续用原来那套返回目标可用性的代码,发现所需的身份**在同一条响应上叠加** ——
        /// 两边各建一条路径的话,"这个目标能不能用"和"你是谁"就会各自演化,而它们本该是同一次往返。
        /// </summary>
        public static string WithInstance(string statusResponse, Router.HostInstanceDescriptor instance)
        {
            ControlResponseFrame? frame = ControlJson.Deserialize<ControlResponseFrame>(statusResponse);
            if (frame == null) return statusResponse;

            frame.Instance = instance;
            return ControlJson.Serialize(frame);
        }

        public static bool TryParseInstanceStatusResponse(
            string response, out Router.HostInstanceDescriptor? instance)
        {
            instance = null;
            ControlResponseFrame? frame = ControlJson.Deserialize<ControlResponseFrame>(response);
            if (frame == null || frame.V != Version || frame.Kind != StatusKind) return false;

            instance = frame.Instance;
            return instance != null;
        }

        public static string BuildErrorResponse(string code, string detail = "")
        {
            return ControlJson.Serialize(new ControlResponseFrame { V = Version, Kind = ErrorKind, Code = code ?? "", Detail = detail ?? "" });
        }

        public static bool TryParseStatusResponse(string response, out string code, out string detail)
        {
            return TryParseResponse(response, StatusKind, out code, out detail);
        }

        public static bool TryParseErrorResponse(string response, out string code, out string detail)
        {
            return TryParseResponse(response, ErrorKind, out code, out detail);
        }

        static bool TryParseResponse(string response, string expectedKind, out string code, out string detail)
        {
            code = "";
            detail = "";
            if (!TryDeserializeStrict(response, out ControlResponseFrame? parsed) || parsed == null)
            {
                return false;
            }
            if (parsed.V != Version || parsed.Kind != expectedKind)
            {
                return false;
            }
            code = parsed.Code ?? "";
            detail = parsed.Detail ?? "";
            return true;
        }

        static bool TryDeserializeStrict<T>(string raw, out T? value) where T : class
        {
            value = null;
            if (string.IsNullOrWhiteSpace(raw))
            {
                return false;
            }

            // 必须是 JSON 对象:拒绝旧冒号分隔帧(如 "CreateSessionEx:...")。
            string trimmed = raw.TrimStart();
            if (trimmed.Length == 0 || trimmed[0] != '{')
            {
                return false;
            }

            if (ControlJson.HasDuplicateProperties(raw))
            {
                return false;
            }

            try
            {
                value = JsonConvert.DeserializeObject<T>(raw, ControlJson.Settings);
                return value != null;
            }
            catch (JsonException)
            {
                return false;
            }
        }

    }
}
