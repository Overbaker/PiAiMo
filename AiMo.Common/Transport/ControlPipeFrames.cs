// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using Newtonsoft.Json;

namespace AiMo.Common.Transport
{
    /// <summary>控制管道 v2 请求帧。<see cref="V"/> 无默认值:缺失(反序列化得 0)即非 v2,由解析器拒绝。</summary>
    public sealed class ControlRequestFrame
    {
        public int V { get; set; }
        public string Verb { get; set; } = "";
        public Guid TargetInstanceId { get; set; }
        public Guid TargetDocumentId { get; set; }
        public string TargetDocumentName { get; set; } = "";

        /// <summary>
        /// GH 会话要作用/烘焙到的 **Rhino** 文档(缺陷 14.4)。
        ///
        /// 这个字段必须与 <see cref="TargetDocumentId"/> **分开**:GH 会话同时有两个文档身份 ——
        /// 一块画布和一个宿主 Rhino 文档,而 <c>TargetDocumentId</c> 只装得下前者。
        /// 此前它根本不上线,于是 GH 侧只能自己去捕获 <c>ActiveDoc</c>,
        /// 调用方指定的 Rhino 目标被静默丢弃。
        ///
        /// Rhino 会话 SHALL NOT 使用它 —— 那一族的文档选择器是 <see cref="TargetDocumentId"/>。
        /// </summary>
        public Guid TargetRhinoDocumentId { get; set; }
        public Guid RunId { get; set; }
        public DateTimeOffset DeadlineUtc { get; set; }
        public string AgentId { get; set; } = "";
        public string ConversationId { get; set; } = "";
        public string ControlSessionId { get; set; } = "";

        /// <summary>
        /// 会话的目标层级。决定这个会话**需要什么**才能建起来:
        /// <c>GhComponent</c> 要有 AiMoGH 组件(代码 lane 必需,脚本得装在组件上),
        /// <c>GhDocument</c> 只要有画布,<c>Host</c> 连画布都不要(如 <c>gh_create_document</c>)。
        /// 缺省 <c>RhinoDocument</c> 与 Rhino lane 一致。
        /// </summary>
        public Targeting.TargetScope Scope { get; set; } = Targeting.TargetScope.RhinoDocument;

        /// <summary>
        /// <c>DescribeLane</c> only (host-integration 12.1): the lane name (<c>HostLaneNames</c>) whose catalog is asked for.
        /// Omitted (not null) on every other verb, so frames sent to hosts that predate the verb stay byte-identical.
        /// </summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public string? Lane { get; set; }
    }

    /// <summary>控制管道 v2 响应帧。</summary>
    public sealed class ControlResponseFrame
    {
        public int V { get; set; }

        /// <summary><see cref="ControlPipeProtocol.StatusKind"/> 或 <see cref="ControlPipeProtocol.ErrorKind"/>。</summary>
        public string Kind { get; set; } = "";
        public string Code { get; set; } = "";
        public string Detail { get; set; } = "";

        /// <summary>CreateSession / ResumeSession 成功时返回的一次控制会话标识。</summary>
        public string ControlSessionId { get; set; } = "";

        /// <summary>
        /// CreateSession 成功时分配的会话管道名。旧协议把它当作**裸字符串**返回,再用一个私有分隔符
        /// 把 TargetInfo 拼在后面 —— 于是每个调用方都得自己切字符串。这里直接给字段。
        /// </summary>
        public string SessionPipeName { get; set; } = "";

        /// <summary>CreateSession 解析出的目标元数据,供调用方锁定后续请求的目标。</summary>
        public Targeting.SkillRunTargetInfo? TargetInfo { get; set; }

        /// <summary>
        /// `Status` 响应携带的本实例自述。发现流程据此把一个管道名对应到一个具体进程。
        ///
        /// 复用第一跳的 <see cref="Router.HostInstanceDescriptor"/> 而不另建镜像 DTO ——
        /// 镜像 DTO 每加一个字段都要在两处改,而漏改的那一侧会静默丢字段。
        /// </summary>
        public Router.HostInstanceDescriptor? Instance { get; set; }

        /// <summary>
        /// <c>DescribeLane</c> result (host-integration 12.1): that lane's full catalog with parameter and result schemas.
        /// Omitted (not null) on every other response.
        /// </summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public Operations.CapabilityCatalog? Catalog { get; set; }
    }
}
