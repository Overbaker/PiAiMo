// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Targeting;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 供 Rhino/GH/AiMoWindows/skill 共享的结构化终态执行结果(<c>aimo.execution/v2</c>)。
    /// 不变量:<see cref="Success"/> 恒等于 <c>Status == Succeeded</c>(计算属性,矛盾报告不可构造)。
    /// Payload / Effects / Grounding 为阶段4 预留字段,阶段0–3 恒为 null。
    /// </summary>
    public sealed class ExecutionReport
    {
        public string SchemaVersion { get; set; } = ControlSchema.ExecutionV2;

        public Guid RunId { get; set; }

        /// <summary>请求里的对话标识原样回写,仅作归属;它不表示任何持有或独占。</summary>
        public string ConversationId { get; set; } = "";

        public ExecutionStatus Status { get; set; } = ExecutionStatus.Created;

        /// <summary>终态一致性:当且仅当 <see cref="Status"/> == <see cref="ExecutionStatus.Succeeded"/>。</summary>
        public bool Success => Status == ExecutionStatus.Succeeded;

        public bool CompileSucceeded { get; set; }
        public string[] CompileDiagnostics { get; set; } = Array.Empty<string>();
        public CompilationPhase CompilationPhase { get; set; } = CompilationPhase.None;

        /// <summary>稳定错误码(块E 的 <c>SkillErrorCodes</c>)。Succeeded 时为空。</summary>
        public string ErrorCode { get; set; } = "";
        public string ErrorDetail { get; set; } = "";

        public string[] Prints { get; set; } = Array.Empty<string>();

        /// <summary>
        /// operation 的 typed 结果,恒为 JSON 对象。
        /// 用 <see cref="JObject"/> 而非 <c>JToken</c>:后者遇到 JSON <c>null</c> 会反序列化成
        /// <c>JValue(Null)</c> 而不是 C# null,于是 <c>Payload == null</c> 这种再自然不过的判断会失效。
        /// operation 的结果本来就都是 typed DTO(即对象),所以收窄类型同时消掉了这个陷阱。
        /// </summary>
        public JObject? Payload { get; set; }

        public string[] Warnings { get; set; } = Array.Empty<string>();

        /// <summary>阶段4 预留:副作用集合。</summary>
        public EffectSet? Effects { get; set; }

        public UndoInfo? UndoInfo { get; set; }

        /// <summary>阶段4 预留:grounding 快照。</summary>
        public GroundingSummary? Grounding { get; set; }

        public string Summary { get; set; } = "";

        public string ResultType { get; set; } = "null";
        public string ResultText { get; set; } = "";

        /// <summary>无窗口 CLI 恒为 false。</summary>
        public bool WindowShown { get; set; }

        /// <summary>
        /// Router 已建立控制会话时为本次 run 的规范 target handle;会话前拒绝时为空。
        /// 空串刻意表示“尚无会话”，不能用 <c>h=-</c>/<c>s=-</c> 冒充可恢复的 handle ——
        /// 那会破坏 <see cref="AiMo.Common.Targeting.TargetHandle"/> 对宿主与会话段必填的硬约束。
        /// </summary>
        public string TargetHandle { get; set; } = "";

        public SkillRunTargetInfo? TargetInfo { get; set; }

        /// <summary>
        /// 仅当 <see cref="Status"/> 为 <see cref="ExecutionStatus.InputRequired"/> 时非空:
        /// 宿主的提问。它是那次 run 留下的**全部**上下文 —— run 本身已经终态并释放了一切。
        /// </summary>
        public InputRequest? InputRequest { get; set; }

        public Timings Timings { get; set; } = new Timings();

        /// <summary>构造一个成功终态报告。</summary>
        public static ExecutionReport Succeeded(Guid runId)
        {
            return new ExecutionReport { RunId = runId, Status = ExecutionStatus.Succeeded };
        }

        /// <summary>构造一个失败/取消/超时终态报告;<paramref name="status"/> 必须为非成功终态。</summary>
        public static ExecutionReport Fault(Guid runId, ExecutionStatus status, string errorCode, string errorDetail = "")
        {
            // 挡的是「非故障终态」而不只是「非终态」:InputRequired 也是终态,但它的 ErrorCode 恒空,
            // 从这里构造出来的必然是一份自相矛盾的报告。
            if (!ExecutionStateMachine.IsFaultTerminal(status))
            {
                throw new ArgumentException("Fault report requires a fault terminal status.", nameof(status));
            }
            if (string.IsNullOrEmpty(errorCode))
            {
                // 不变量:非 Succeeded 终态的 ErrorCode 必须非空。
                throw new ArgumentException("Fault report requires a non-empty ErrorCode.", nameof(errorCode));
            }
            return new ExecutionReport
            {
                RunId = runId,
                Status = status,
                ErrorCode = errorCode ?? "",
                ErrorDetail = errorDetail ?? "",
            };
        }

        /// <summary>
        /// 校验终态不变量:必须为终态;**故障终态** ErrorCode 非空;非故障终态(Succeeded、InputRequired)
        /// ErrorCode/ErrorDetail 均为空。公开 setter/反序列化可绕过工厂,故 IO 边界(发布前)与执行侧
        /// SHALL 显式调用此校验。
        ///
        /// 分野按 <see cref="ExecutionStateMachine.IsFaultTerminal"/> 而不是"是不是 Succeeded" ——
        /// 后者会把 <see cref="ExecutionStatus.InputRequired"/> 误判成失败,进而要求它带一个它本就不该有的错误码。
        /// </summary>
        public bool IsValidTerminal(out string reason)
        {
            if (!ExecutionStateMachine.IsTerminal(Status))
            {
                reason = "Report status is not terminal.";
                return false;
            }
            if (ExecutionStateMachine.IsFaultTerminal(Status))
            {
                if (string.IsNullOrEmpty(ErrorCode))
                {
                    reason = "Fault terminal report must have a non-empty ErrorCode.";
                    return false;
                }
            }
            else if (!string.IsNullOrEmpty(ErrorCode) || !string.IsNullOrEmpty(ErrorDetail))
            {
                reason = $"{Status} report must have empty ErrorCode/ErrorDetail.";
                return false;
            }

            // 提问与状态必须**互为充要**。
            // 一份没有提问的 `InputRequired` 是个死局:它是终态、资源已释放,而调用方拿不到
            // 任何可以据以继续的东西 —— 从外面看,它与"运行失败了但没说为什么"无法区分。
            // 反过来,别的终态挂着一份提问,会让调用方去回答一次早已结束的运行。
            bool asksForInput = Status == ExecutionStatus.InputRequired;
            if (asksForInput != (InputRequest != null))
            {
                reason = asksForInput
                    ? "An InputRequired report must carry an InputRequest."
                    : $"{Status} report must not carry an InputRequest.";
                return false;
            }
            if (asksForInput && InputRequest!.InputRequestId == Guid.Empty)
            {
                reason = "An InputRequest must have a non-empty InputRequestId.";
                return false;
            }

            reason = "";
            return true;
        }
    }
}
