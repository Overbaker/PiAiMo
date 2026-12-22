// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using Newtonsoft.Json.Linq;

namespace AiMo.Router.Core.Composer
{
    public enum ComposerAction
    {
        /// <summary>纯离线:从规格生成组件脚本,不接触 Grasshopper。</summary>
        ComponentScaffold = 0,

        /// <summary>装脚本 → 接线 → 还原脚本,三步共用同一目标锁。</summary>
        ComponentApply = 1,
    }

    /// <summary>
    /// 一次 composer 调用。
    ///
    /// 规格以 <see cref="JObject"/> **随请求带进来**,而不是一个路径 ——
    /// router 与客户端不共享文件系统这条假设,是从前 CLI 形态才成立的。
    /// </summary>
    public sealed class ComposerCommand
    {
        public Guid RunId { get; set; }

        /// <summary>目标宿主实例。与 skill run 同样必填 —— composer 的 apply 会真的改画布。</summary>
        public Guid HostInstanceId { get; set; }

        /// <summary>稳定编排者身份,透传给 composer 每一步建的会话。空值会被 router 判死。</summary>
        public string AgentId { get; set; } = "";

        /// <summary>对话身份,与 <see cref="AgentId"/> 一同透传;仅追踪不锁定。</summary>
        public string ConversationId { get; set; } = "";

        public ComposerAction Action { get; set; } = ComposerAction.ComponentScaffold;

        public JObject? Spec { get; set; }

        /// <summary>可选落盘路径。为空表示只把生成的代码回给调用方,不写任何文件。</summary>
        public string OutputPath { get; set; } = "";

        public SkillRunTargetSelector Target { get; set; } = new SkillRunTargetSelector { Kind = TargetKind.Grasshopper };

        public DateTimeOffset DeadlineUtc { get; set; }

        public bool LangInCN { get; set; } = true;
    }

    /// <summary>composer 的结果。失败同样是一个值 —— 带稳定码,不是异常文本。</summary>
    public sealed class ComposerResult
    {
        public bool Ok { get; set; }

        public string ErrorCode { get; set; } = "";
        public string ErrorDetail { get; set; } = "";

        public string DisplayLabel { get; set; } = "";

        /// <summary>实际写入的路径;没要求落盘时为空。</summary>
        public string OutputPath { get; set; } = "";

        /// <summary>生成的组件脚本。仅在没要求落盘时回带 —— 否则调用方拿到两份同样的东西。</summary>
        public string Code { get; set; } = "";

        public ExecutionReport? Report { get; set; }

        public ExecutionReport? WireApplyReport { get; set; }

        public SkillRunTargetInfo? Target { get; set; }

        public static ComposerResult Failed(string code, string detail) =>
            new ComposerResult { Ok = false, ErrorCode = code, ErrorDetail = detail ?? "" };
    }

    /// <summary>带稳定错误码的 composer 失败。诊断文案在 detail 里,码本身不得替换成自然语言。</summary>
    /// <summary>
    /// composer 一步失败时携带稳定码往上抛。派生自 <see cref="Sequence.SequenceFailure"/> ——
    /// 目标锁已上提为序列的公共件,它抛的是基类型,composer 的 catch 必须能接住。
    /// </summary>
    public sealed class ComposerFailure : Sequence.SequenceFailure
    {
        public ComposerFailure(string code, string detail) : base(code, detail)
        {
        }
    }

}
