// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO;
using AiMo.Common.Execution;
using AiMo.Router.Core.Abstractions;

namespace AiMo.Router.Core
{
    /// <summary>
    /// 宿主已经给出了稳定码的失败。
    ///
    /// 传输适配器负责把线上的错误帧解析成这个异常 —— 稳定码**不该**以「一段 JSON 塞进
    /// <c>Exception.Message</c>」的形式穿过核心,那样核心就得会读第一/第二跳的帧格式,
    /// 而核心与传输无关正是本次重构的全部目的。
    /// </summary>
    public sealed class HostFaultException : Exception
    {
        public HostFaultException(string code, string detail)
            : base(string.IsNullOrEmpty(detail) ? code : detail)
        {
            Code = string.IsNullOrEmpty(code) ? SkillErrorCodes.RuntimeFailed : code;
            Detail = detail ?? "";
        }

        public string Code { get; }
        public string Detail { get; }
    }

    /// <summary>一次宿主故障的判定结果:终态状态 + 稳定码 + 诊断。</summary>
    public readonly record struct HostFault(ExecutionStatus Status, string Code, string Detail);

    /// <summary>
    /// 把第二跳的故障翻译成**互相区分**的稳定码。
    ///
    /// 存在的理由是一个真实的误导:先前宿主在执行途中消失,链路上抛出的是「会话管道在终态之前关闭」,
    /// 一路冒到通用 catch,最后以 <c>ResponseWriteFailed</c>(报告写入失败)收场 ——
    /// 而磁盘完全正常。调用方据此去查权限与磁盘,真正的原因是 Rhino 已经不在了。
    ///
    /// 能区分到什么程度,取决于第二跳能观察到什么。会话断开之后**再探一次控制端点**,
    /// 就把三种情况分了开来:端点没了(进程终止)、端点在但不应答(进程卡住)、
    /// 端点应答(宿主健在,只是这条会话断了)。
    ///
    /// **正常退出与崩溃分不开** —— 两者在管道上都只是句柄关闭,没有任何可观察的差别;
    /// 要分开必须让插件在关停时先发一个告别帧,而改第二跳协议是本期的明确非目标。
    /// 故两者同归 <see cref="SkillErrorCodes.HostTerminated"/>,并在这里写明为什么,
    /// 而不是凭一个猜测发明出两个码来。
    /// </summary>
    public static class HostFaultTranslator
    {
        /// <summary>会话建立之前的失败:宿主给的稳定码原样保留,其余按异常类型归类。</summary>
        public static HostFault ForSessionSetup(Exception exception)
        {
            ArgumentNullException.ThrowIfNull(exception);

            return exception switch
            {
                // 目标占用、找不到组件、管道不可用…… 宿主已经说清楚了,不转写。
                HostFaultException fault => new HostFault(ExecutionStatus.Failed, fault.Code, fault.Detail),
                InvalidDataException => new HostFault(
                    ExecutionStatus.Failed, SkillErrorCodes.HostProtocolViolation, exception.Message),
                _ => new HostFault(
                    ExecutionStatus.Failed, SkillErrorCodes.ControlPipeUnavailable, exception.ToString()),
            };
        }

        /// <summary>
        /// 执行途中会话断了。<paramref name="reachability"/> 是断开**之后**探到的宿主状态 ——
        /// 探测必须在断开之后做,断开之前探到的"健在"说明不了任何事。
        /// </summary>
        public static HostFault ForBrokenSession(HostReachability reachability, Exception exception)
        {
            ArgumentNullException.ThrowIfNull(exception);

            if (exception is HostFaultException fault)
            {
                return new HostFault(ExecutionStatus.Failed, fault.Code, fault.Detail);
            }
            if (exception is InvalidDataException && reachability == HostReachability.Responsive)
            {
                // 宿主健在却发来看不懂的帧 —— 那是协议问题,不是连接问题。
                return new HostFault(ExecutionStatus.Failed, SkillErrorCodes.HostProtocolViolation, exception.Message);
            }

            return reachability switch
            {
                HostReachability.Absent => new HostFault(
                    ExecutionStatus.Failed, SkillErrorCodes.HostTerminated,
                    "Host process is gone; the session ended before a terminal report. " + exception.Message),
                HostReachability.Unresponsive => new HostFault(
                    ExecutionStatus.Failed, SkillErrorCodes.HostUnresponsive,
                    "Host is still running but no longer answers its control endpoint. " + exception.Message),
                _ => new HostFault(
                    ExecutionStatus.Failed, SkillErrorCodes.HostSessionLost,
                    "Host is healthy but this execution session dropped. " + exception.Message),
            };
        }

        /// <summary>
        /// 一次运行以取消/超时收场,而宿主既没有自己给出终态、也没有在排空期内认领这次取消。
        ///
        /// 这条路上「活儿本来就慢」与「宿主已经变成砖」在调用方看来是**同一个** <c>TimedOut</c>,
        /// 而两者要做的事完全相反:前者该加时间重试,后者重试多少次都一样、必须先把宿主弄回来。
        /// 把它们分开的手段与 <see cref="ForBrokenSession"/> 是同一个 —— **事后再探一次控制端点**。
        ///
        /// 返回 <c>null</c> 表示**不改写**:端点应答说明宿主健在,那么超时就是真的超时,
        /// 调用点保持它原本的 <c>TimedOut</c> / <c>Cancelled</c>。
        /// 这里不为这条路新增稳定码 —— 「宿主卡住」已经有 <see cref="SkillErrorCodes.HostUnresponsive"/>,
        /// 再造一个只会让调用方多一个含义重叠的分支要处理。
        /// </summary>
        public static HostFault? ForAbandonedRun(HostReachability reachability)
        {
            return reachability switch
            {
                HostReachability.Absent => new HostFault(
                    ExecutionStatus.Failed, SkillErrorCodes.HostTerminated,
                    "Host process is gone; it never reported a terminal state for this run."),
                HostReachability.Unresponsive => new HostFault(
                    ExecutionStatus.Failed, SkillErrorCodes.HostUnresponsive,
                    "Host is still running but answers neither this run nor its control endpoint; "
                        + "retrying will not help until the host is recovered."),
                _ => null,
            };
        }
    }
}
