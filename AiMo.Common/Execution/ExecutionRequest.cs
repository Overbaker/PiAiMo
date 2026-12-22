// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Grasshopper;
using AiMo.Common.Targeting;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 交给 <see cref="Abstractions.IExecutor"/> 的进程内执行载荷(<c>aimo.execution/v2</c>)。
    /// 取代旧 IExecutorInfo:C# lane 携带已编译程序集与外部引用,GH lane 携带脚本包。
    /// </summary>
    public sealed class ExecutionRequest
    {
        public string SchemaVersion { get; set; } = ControlSchema.ExecutionV2;

        public Guid RunId { get; set; }

        /// <summary>对话标识,仅追踪不锁定:透传作归属,不参与任何准入(租约 / 队列 / 会话 / 目标)。</summary>
        public string ConversationId { get; set; } = "";

        public ExecutionKind Kind { get; set; } = ExecutionKind.CSharpCode;

        public SkillRunTargetSelector Target { get; set; } = new SkillRunTargetSelector();

        /// <summary>C# lane:已编译主程序集路径。</summary>
        public string AssemblyPath { get; set; } = "";

        /// <summary>C# lane:需一并加载的外部程序集路径。</summary>
        public string[] ExternalAssemblyPaths { get; set; } = Array.Empty<string>();

        /// <summary>GH lane:脚本分段包(可空,仅 GhCode 使用)。</summary>
        public GhScriptPackage? GhScript { get; set; }

        /// <summary>operation lane:操作标识 + 精确版本 + 参数(绑定与校验在插件侧)。</summary>
        public string OperationName { get; set; } = "";
        public string OperationVersion { get; set; } = "";
        public JObject? Parameters { get; set; }

        /// <summary>乐观并发:期望的目标 generation。</summary>
        public long ExpectedGeneration { get; set; }

        /// <summary>
        /// Operation lane only: whether an operation that consumes input objects (booleans, extrude, loft, offset,
        /// pipe, project, split, sweep) keeps them. One envelope field instead of a parameter repeated on ten
        /// operations (host-integration 9.2, user decision Q2 2026-09-25). Null = <see cref="DefaultKeepInputs"/>;
        /// operations that consume nothing ignore it. Omitted on the wire when null, so a host that predates the
        /// field refuses an explicit value as an unknown member instead of silently consuming inputs.
        /// </summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public bool? KeepInputs { get; set; }

        /// <summary>The documented default when <see cref="KeepInputs"/> is omitted: inputs are kept.</summary>
        public const bool DefaultKeepInputs = true;

        public string UndoPolicy { get; set; } = UndoPolicies.PerRun;

        public GroundingMode GroundingMode { get; set; } = GroundingMode.Summary;

        public DateTimeOffset DeadlineUtc { get; set; }

        /// <summary>执行端提示/消息是否使用中文。</summary>
        public bool LangInCN { get; set; }

        /// <summary>本次执行作用的目标层级。</summary>
        public TargetScope Scope { get; set; } = TargetScope.RhinoDocument;

        /// <summary>
        /// 这次运行是哪一次 <c>InputRequired</c> 的续作。空 = 不是重试。
        ///
        /// **它不是 <see cref="RunId"/> 的替代品**:带答案的重试必须换一个新的 <c>RunId</c>,
        /// 原来那个永远保持终态。沿用旧 id 重发会因摘要不匹配被拒。
        /// </summary>
        public Guid ContinuationOfRunId { get; set; }

        /// <summary>带回上一次提问的答案。空 = 不是重试。</summary>
        public InputResponses? InputResponses { get; set; }
    }
}
