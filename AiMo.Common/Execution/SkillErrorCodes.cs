// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Transport;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 稳定的机器可读错误码(与 SKILL.md 一致)。控制管道返回的稳定码原样进入 <see cref="ExecutionReport.ErrorCode"/>,
    /// 不得转写成自然语言。管道级码复用 <see cref="ControlPipeProtocol"/> 常量(单一字符串来源)。
    /// </summary>
    public static class SkillErrorCodes
    {
        // —— 请求 / 编译 / 运行(执行级) ——
        public const string InvalidRequest = "InvalidRequest";
        public const string RequestExpired = "RequestExpired";
        public const string CompileFailed = "CompileFailed";
        public const string RuntimeFailed = "RuntimeFailed";
        public const string ExecutionCancelled = "ExecutionCancelled";
        public const string ExecutionTimedOut = "ExecutionTimedOut";
        public const string ResponseWriteFailed = "ResponseWriteFailed";

        // —— 目标(执行级) ——
        /// <summary>
        /// 目标在会话建立后漂移了。执行侧与控制管道**都**会发出它(前者:run 中途文档被关/换;
        /// 后者:resume 回来的活体元数据与 handle 不符),故字符串来源统一在 <see cref="ControlPipeProtocol"/>。
        /// </summary>
        public const string TargetChanged = ControlPipeProtocol.StatusTargetChanged;
        public const string TargetInfoMissing = "TargetInfoMissing";

        // —— operation lane ——
        /// <summary>目录里没有这个操作名。</summary>
        public const string OperationNotFound = "OperationNotFound";
        /// <summary>操作名存在但没有请求的那个版本(精确匹配,无 latest、无范围)。</summary>
        public const string OperationVersionUnsupported = "OperationVersionUnsupported";
        /// <summary>参数未知字段/重复键/缺必填/禁 null/类型错/非有限数/越界。绑定期拒绝,不碰宿主 API。</summary>
        public const string InvalidOperationParameters = "InvalidOperationParameters";
        /// <summary>操作声明的目标层级与会话解析出的目标不符。</summary>
        public const string OperationTargetMismatch = "OperationTargetMismatch";
        /// <summary>handler 自身执行失败。</summary>
        public const string OperationExecutionFailed = "OperationExecutionFailed";
        public const string DocumentSaveAsRequired = "DocumentSaveAsRequired";
        /// <summary>请求携带的 ExpectedGeneration 与目标当前世代不符(乐观并发)。</summary>
        public const string TargetGenerationMismatch = "TargetGenerationMismatch";

        // —— 取消 ——
        /// <summary>CancelRun 已受理(不代表已停止:进行中的宿主调用不可抢占)。</summary>
        public const string CancelAccepted = "CancelAccepted";
        /// <summary>CancelRun 找不到该 RunId(从未存在,或终态保留期已过)。</summary>
        public const string RunNotFound = "RunNotFound";

        /// <summary>
        /// CancelRun 来晚了:该 run 已经有终态了。
        ///
        /// 与 <see cref="CancelAccepted"/> **必须分开**:两者都表示"没什么可停了",但含义相反 ——
        /// 一个是"我已受理,结果待定",一个是"结果已经产生,你看到的就是最终答案"。
        /// 压成同一个码,调用方就分不出「取消生效了」与「根本没赶上」,
        /// 而这恰好也让测试无法证明取消真的作用在一个**在跑的** run 上。
        /// </summary>
        public const string RunAlreadyTerminal = "RunAlreadyTerminal";

        // —— Router(第一跳) ——
        /// <summary>并发派发已满。**不排队**:排队会把"忙"伪装成"慢",调用方无从退避。</summary>
        public const string RouterBusy = "RouterBusy";
        /// <summary>Router 正在关停,不再受理新请求。</summary>
        public const string RouterStopping = "RouterStopping";
        /// <summary>Router 自身出错(非宿主、非请求)。</summary>
        public const string RouterFailed = "RouterFailed";

        // —— 宿主故障(第二跳)。**必须互相区分** ——
        // 先前整片都塌陷成 ResponseWriteFailed / 通用失败,于是"Rhino 崩了"与"报告写不进磁盘"
        // 对调用方长得一模一样,而这两件事要求做的事完全相反。
        //
        // 能区分到什么程度受限于第二跳能观察到什么:会话断开之后再探一次控制管道,
        // 就能把「进程没了」「进程在但不应答」「进程健在只是这条会话断了」三者分开。
        // **正常退出与崩溃在管道上没有任何可区分的痕迹**(两者都只是句柄关闭),故同归
        // <see cref="HostTerminated"/>;要分开它们需要改第二跳协议,而那是本期的明确非目标。

        /// <summary>执行途中宿主进程消失(正常退出或崩溃 —— 线上无痕迹可区分)。</summary>
        public const string HostTerminated = "HostTerminated";
        /// <summary>宿主进程还在,但已经不应答控制管道。</summary>
        public const string HostUnresponsive = "HostUnresponsive";
        /// <summary>宿主健在且应答,但本次执行的会话管道断了。</summary>
        public const string HostSessionLost = "HostSessionLost";
        /// <summary>宿主发来畸形帧或与协议不符的帧。</summary>
        public const string HostProtocolViolation = "HostProtocolViolation";
        /// <summary>宿主自报的版本不在支持范围内。</summary>
        public const string HostVersionUnsupported = "HostVersionUnsupported";

        /// <summary>帧的协议版本不是本端支持的那个。插件与 Router 必须同步升级,不做降级兼容。</summary>
        public const string ProtocolVersionUnsupported = "ProtocolVersionUnsupported";

        // —— 实例寻址与 target handle ——

        /// <summary>handle 格式合法,但这个宿主实例从未被发现过。</summary>
        public const string HostInstanceNotFound = "HostInstanceNotFound";

        /// <summary>
        /// 这个宿主实例曾经在,现在不在了。**与 <see cref="HostInstanceNotFound"/> 分开**:
        /// 前者是"你记的这个还在吗"(答:已经走了),后者是"你从哪听说的"(答:没这回事),
        /// 调用方的处置完全不同 —— 前者重新发现即可,后者说明它的状态已经错乱。
        /// </summary>
        public const string HostInstanceGone = "HostInstanceGone";

        /// <summary>target handle 不是规范形式。解析严格,不做宽容修正。</summary>
        public const string InvalidTargetHandle = "InvalidTargetHandle";

        /// <summary>
        /// handle 形式合法、实例也在,但它指的绑定/文档/组件已经不在了。
        /// 由控制管道发出,故字符串来源在 <see cref="ControlPipeProtocol"/>。
        /// </summary>
        public const string TargetHandleExpired = ControlPipeProtocol.StatusTargetHandleExpired;

        // —— 交互输入(MRTR) ——

        /// <summary>作答的 InputRequestId 未知、不匹配,或已被消费。</summary>
        public const string InvalidInputResponse = "InvalidInputResponse";

        /// <summary>提问已过期。</summary>
        public const string InputRequestExpired = "InputRequestExpired";

        /// <summary>
        /// 宿主没有上报它那一代的核心 BCL 引用集,而代码 lane 又必须知道它。
        ///
        /// **只对跨代的情形失败**:编译方是 .NET 8 的 Router,给 net8 宿主编译时用自己的引用集是同代、
        /// 可用(只记诊断);给 net48 宿主编译时用自己的就是错的 —— 那会编出装不上的 DLL,
        /// 而症状出现在装载期、错因指向别处。宁可在这里以稳定码失败。
        /// </summary>
        public const string HostReferenceSetUnavailable = "HostReferenceSetUnavailable";

        // —— 控制管道返回的稳定码(原样进入报告;单一来源 = ControlPipeProtocol) ——
        public const string ControlPipeUnavailable = ControlPipeProtocol.StatusControlPipeUnavailable;
        public const string ControlPipeBusy = ControlPipeProtocol.StatusControlPipeBusy;
        public const string TargetAiMoGHBusy = ControlPipeProtocol.StatusTargetAiMoGHBusy;
        public const string TargetAiMoGHNotFound = ControlPipeProtocol.StatusTargetAiMoGHNotFound;
        public const string NoAiMoGHRegistered = ControlPipeProtocol.StatusNoAiMoGHRegistered;
        public const string NoAiMoGHRegisteredInDocument = ControlPipeProtocol.StatusNoAiMoGHRegisteredInDocument;
        public const string MultipleAiMoGHRegistered = ControlPipeProtocol.StatusMultipleAiMoGHRegistered;
        public const string MultipleAiMoGHRegisteredInDocument = ControlPipeProtocol.StatusMultipleAiMoGHRegisteredInDocument;
        public const string DuplicateTargetInstanceAcrossDocuments = ControlPipeProtocol.StatusDuplicateTargetInstanceAcrossDocuments;
        public const string InvalidTargetInstanceId = ControlPipeProtocol.StatusInvalidTargetInstanceId;
        public const string InvalidTargetDocumentId = ControlPipeProtocol.StatusInvalidTargetDocumentId;
        public const string TargetDocumentNotFound = ControlPipeProtocol.StatusTargetDocumentNotFound;
        public const string AmbiguousTargetDocumentName = ControlPipeProtocol.StatusAmbiguousTargetDocumentName;
    }
}
