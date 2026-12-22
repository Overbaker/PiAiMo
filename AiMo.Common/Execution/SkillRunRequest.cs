// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using AiMo.Common.Targeting;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// skill 调用 AiMoWindows CLI 的 v2 请求载荷(<c>aimo.skill-run/v2</c>)。
    /// 已删除死语义:RequestId / TargetMode / TargetInstanceId / TargetDocumentId / TargetDocumentName / AutoRun / ShowWindow。
    /// 混合模型扩展位:AgentId / ConversationId / Kind / TargetRef / ExpectedGeneration / UndoPolicy / GroundingMode / DeadlineUtc。
    /// </summary>
    public sealed class SkillRunRequest
    {
        public string SchemaVersion { get; set; } = ControlSchema.SkillRunV2;

        /// <summary>全链路不变的运行标识。</summary>
        public Guid RunId { get; set; }

        /// <summary>
        /// 目标宿主实例,**必填**。先经 <c>ListInstances</c> 拿到,再原样带回来。
        ///
        /// 不可省略:省略就意味着 router 要替调用方挑一个,而"挑一个"正是先前那个不报错的随机落点缺陷 ——
        /// 同一用户下多个 Rhino 进程监听同名管道,Windows 交给任意一个。解析不到即以稳定码失败,不回落。
        /// </summary>
        public Guid HostInstanceId { get; set; }

        /// <summary>外部编排者提供的稳定 agent 身份键(块F 绑定用;非展示文本)。</summary>
        public string AgentId { get; set; } = "";

        /// <summary>
        /// 外部编排者提供的对话标识。**仅追踪不锁定**(用户拍板 2026-09-28):原样进入会话绑定、幂等摘要与终态报告作归属,
        /// 从不锁定、预留或转移目标、租约、队列槽位或会话;resume 只按 (ControlSessionId, AgentId) 解析。
        /// </summary>
        public string ConversationId { get; set; } = "";

        public ExecutionKind Kind { get; set; } = ExecutionKind.CSharpCode;

        /// <summary>
        /// 本次执行作用的目标层级。**由调用方显式声明** —— CLI 保持 operation 无关,
        /// 它不知道也不该知道哪些操作是宿主级的(否则每加一条宿主级操作都要改 CLI)。
        /// 代码 lane 用默认:Rhino → RhinoDocument,GH → GhComponent(脚本得装在组件上)。
        /// </summary>
        public Targeting.TargetScope Scope { get; set; } = Targeting.TargetScope.RhinoDocument;

        public string FullCode { get; set; } = "";

        /// <summary>
        /// operation lane:操作标识 + 精确版本 + 参数。
        /// <see cref="Parameters"/> 是 <see cref="JObject"/> 而非 object —— CLI 保持 operation 无关,
        /// 参数的类型化与校验全部在插件侧完成,故这里只需一个能原样转发且可递归查重复键的载荷。
        /// </summary>
        public string OperationName { get; set; } = "";
        public string OperationVersion { get; set; } = "";
        public JObject? Parameters { get; set; }

        /// <summary>终态报告的原子发布路径。</summary>
        public string ResponsePath { get; set; } = "";

        public SkillRunTargetSelector Target { get; set; } = new SkillRunTargetSelector();

        /// <summary>
        /// 规范 target handle；空串表示首次建会话。
        ///
        /// 沿用这个阶段 4 预留位而不再造一个同义字段，是为了让已经进入请求摘要与 wire contract 的
        /// 身份位继续只有一个来源。它虽与 Session.TargetRef 同名，但后者是宿主内部的目标快照类型，
        /// 这里始终是跨 Router 边界的字符串 handle，二者不在同一语义层。
        /// </summary>
        public string TargetRef { get; set; } = "";

        /// <summary>
        /// 乐观并发:期望的目标 generation。0 = not supplied: mutating document-scoped operations refuse it with
        /// <c>TargetGenerationMismatch</c>; Host-scope operations take the current generation (host-integration 9.6).
        /// </summary>
        public long ExpectedGeneration { get; set; }

        /// <summary>
        /// Operation lane only: keep the input objects of an operation that consumes them. Null = keep
        /// (<see cref="ExecutionRequest.DefaultKeepInputs"/>). Envelope field (host-integration 9.2): the Router passes
        /// it through to the host unchanged and refuses it on the code lanes. Omitted on the wire when null, so every
        /// request without it keeps its existing bytes and digest; clients send it only to a Router that reports
        /// <see cref="Router.RouterStatus.OperationKeepInputsFeature"/>.
        /// </summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public bool? KeepInputs { get; set; }

        /// <summary>
        /// 这次运行是哪一次 <c>InputRequired</c> 的续作。空 = 不是重试。
        ///
        /// **带答案的重试必须换一个新的 <see cref="RunId"/>**,原来那个永远保持终态 ——
        /// 沿用旧 id 重发会因摘要不匹配被拒。这两个字段都进摘要,所以"带同样答案的同一次重试"仍然幂等。
        /// </summary>
        public Guid ContinuationOfRunId { get; set; }

        /// <summary>带回上一次提问的答案。空 = 不是重试。</summary>
        public InputResponses? InputResponses { get; set; }

        public string UndoPolicy { get; set; } = UndoPolicies.PerRun;

        public GroundingMode GroundingMode { get; set; } = GroundingMode.Summary;

        public DateTimeOffset DeadlineUtc { get; set; }

        public string Author { get; set; } = "";
        public string Description { get; set; } = "";
        public string Question { get; set; } = "";

        /// <summary>
        /// 本次运行的语言。由请求携带而非读进程全局标志 —— 常驻进程里两个并发请求
        /// 无法各自选择语言,而全局标志的初值也不由 culture 派生。默认 true 与既有进程默认一致。
        /// </summary>
        public bool LangInCN { get; set; } = true;

        /// <summary>
        /// CSharpCode lane only: the other source files of a multi-file code package. <see cref="FullCode"/> stays
        /// the entry script (same AiMo script contract as a single-file run); each file here is compiled as its own
        /// syntax tree with its package path, in the same assembly and against the host-reported reference set.
        /// Never concatenated into <see cref="FullCode"/>. Null (omitted on the wire) for ordinary single-file runs,
        /// so an older router rejects a package as an unknown field instead of silently compiling the entry alone.
        /// </summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public CodePackageSourceFile[]? SupportFiles { get; set; }
    }

    /// <summary>One non-entry source file of a multi-file C# code package.</summary>
    public sealed class CodePackageSourceFile
    {
        public const int MaxFiles = 255;

        /// <summary>Portable package-relative path ending in <c>.cs</c>; used as the syntax-tree path in diagnostics.</summary>
        public string Path { get; set; } = "";

        public string Content { get; set; } = "";

        /// <summary>
        /// Bounded, portable, unique <c>.cs</c> files. <paramref name="budgetBytes"/> is shared with the entry script,
        /// so a package is never larger than one ordinary run payload.
        /// </summary>
        public static bool Validate(CodePackageSourceFile[] files, long budgetBytes, out string detail)
        {
            detail = "";
            if (files == null || files.Length == 0 || files.Length > MaxFiles)
            {
                detail = $"SupportFiles must contain 1..{MaxFiles} files when present.";
                return false;
            }
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            long total = 0;
            foreach (CodePackageSourceFile file in files)
            {
                string path = file?.Path ?? "";
                if (path.Length == 0 || path.Length > 512 || !path.EndsWith(".cs", StringComparison.OrdinalIgnoreCase)
                    || path.IndexOfAny(new[] { '\\', ':', '%', '<', '>', '"', '|', '?', '*' }) >= 0
                    || path.Any(c => c < 0x20 || c == 0x7f)
                    || path.Split('/').Any(part => part.Length == 0 || part == "." || part == ".." || part.EndsWith(".", StringComparison.Ordinal) || part.EndsWith(" ", StringComparison.Ordinal)))
                {
                    detail = $"SupportFiles path '{path}' is not a portable relative .cs path.";
                    return false;
                }
                if (!seen.Add(path))
                {
                    detail = $"SupportFiles path '{path}' is duplicated.";
                    return false;
                }
                string content = file!.Content ?? "";
                if (content.Length == 0 || content.IndexOf('\0') >= 0)
                {
                    detail = $"SupportFiles '{path}' is empty or not text.";
                    return false;
                }
                total += Encoding.UTF8.GetByteCount(content);
                if (total > budgetBytes)
                {
                    detail = "SupportFiles exceed the run payload budget.";
                    return false;
                }
            }
            return true;
        }
    }
}
