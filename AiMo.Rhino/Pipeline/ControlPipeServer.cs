// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Session;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Core.Pipeline;
using System.Collections.Generic;
using System;

namespace AiMo.Rhino.Pipeline
{
    /// <summary>
    /// 控制管道服务端的Rhino特化。
    ///
    /// 监听池、带 ACL 的管道创建、线程根兜底、分帧读写、收尾全部在
    /// <see cref="ControlPipeServerBase"/>，这里只剩**帧动词到会话调用的翻译** ——
    /// 那是两个宿主真正不同的地方。
    /// </summary>
    class ControlPipeServer : ControlPipeServerBase
    {
        readonly SessionHost host;

        public ControlPipeServer(SessionHost host)
            : base(ControlTarget.Rhino, "AiMo Control Pipe", "control pipe")
        {
            this.host = host;
        }

        protected override string HandleRequest(string request)
        {
            try
            {
                if (!ControlPipeProtocol.TryParseRequest(request, out ControlRequestFrame frame))
                {
                    return ControlPipeProtocol.BuildErrorResponse(ControlPipeProtocol.StatusUnknownRequest, request);
                }

                switch (frame.Verb)
                {
                    case ControlPipeProtocol.CreateSessionVerb:
                        // 选择器**必须原样传下去**。先前这里只传 agent/conversation,于是 SessionHost 无条件
                        // 捕获活动文档 —— 请求指名的文档被静默丢弃,一次 run 可能落在错误的文档上且不报错。
                        string pipeName = host.CreateSession(
                            out SkillRunTargetInfo targetInfo,
                            out ControlSessionId controlSessionId,
                            frame.TargetDocumentId, frame.TargetDocumentName,
                            frame.AgentId, frame.ConversationId, frame.Scope);
                        return ControlPipeProtocol.BuildSessionResponse(pipeName, targetInfo, controlSessionId.Value);

                    case ControlPipeProtocol.ResumeSessionVerb:
                        string resumedPipe = host.ResumeSession(
                            out SkillRunTargetInfo resumedTarget, out ControlSessionId resumedSessionId,
                            frame.ControlSessionId, frame.AgentId);
                        return ControlPipeProtocol.BuildSessionResponse(resumedPipe, resumedTarget, resumedSessionId.Value);

                    case ControlPipeProtocol.CancelRunVerb:
                        // 受理即返回,不等 run 真的停 —— 宿主调用不可抢占,假装能抢占才是错的。
                        return ControlPipeProtocol.BuildCancelResponse(host.CancelRun(frame.RunId), frame.RunId.ToString());

                    case ControlPipeProtocol.StatusVerb:
                        // 目标可用性与"你是谁"叠在同一次往返上:发现流程不必再多一个动词。
                        return ControlPipeProtocol.WithInstance(host.GetStatus(), host.DescribeInstance());

                    case ControlPipeProtocol.DescribeLaneVerb:
                        // host-integration 12.1: per-process registry, no session, no target, no UI thread.
                        return ControlPipeProtocol.BuildDescribeLaneResponse(frame.Lane);

                    default:
                        return ControlPipeProtocol.BuildErrorResponse(ControlPipeProtocol.StatusUnknownRequest, request);
                }
            }
            catch (Exception ex)
            {
                // 服务端内部以「已成型的错误响应」作为异常消息传递稳定码(GH 端同约定),原样透出。
                if (ControlPipeProtocol.TryParseErrorResponse(ex.Message, out _, out _))
                {
                    return ex.Message;
                }
                return ControlPipeProtocol.BuildErrorResponse(ControlPipeProtocol.StatusSessionAllocationFailed, ex.ToString());
            }
        }
    }
}
