// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Targeting;

namespace AiMo.Common.Session
{
    /// <summary>
    /// agent 对话 ↔ 目标 的**进程内**绑定。键 = <see cref="ControlSessionId"/>。
    /// **不含 AI transcript 正文**(executor 不托管 AI);仅存目标/会话绑定以支持跨 run / 跨新对话 resume。
    ///
    /// <para>键曾经是 <c>(DocumentKey, AgentId)</c> —— 于是同一 agent 的两个对话落在同一文档上时
    /// 互相覆盖绑定,并复用同一个 <see cref="ControlSessionId"/>。改以会话 id 为键后该问题消失。</para>
    ///
    /// <para><b>不落盘。</b><see cref="HostInstanceId"/> 标识一次**进程存在**,宿主重启后所有 handle
    /// 必然失效,把绑定保留到重启之后不产生任何可用能力。既然只活在进程内,运行期身份
    /// (<see cref="TargetRef.RhinoDocumentId"/>)就是有效的目标引用 —— 未保存的文档因此也能取得
    /// 绑定与 handle,不再要求磁盘路径那个"跨进程稳定键"。</para>
    /// </summary>
    public sealed class SessionBinding
    {
        public string AgentId { get; set; } = "";
        /// <summary>仅记账 / 归属。绑定的解析键是 (ControlSessionId, AgentId),从不按对话解析,也不因对话而独占目标。</summary>
        public string ConversationId { get; set; } = "";
        public ControlSessionId ControlSessionId { get; set; }

        /// <summary>铸造这条绑定的那一次进程存在(<see cref="Transport.HostInstanceIdentity.Current"/>)。</summary>
        public Guid HostInstanceId { get; set; }

        /// <summary>
        /// 会话作用的目标层级。resume 必须重建**同一层级** —— 早先 GH 侧硬编码成组件会话,
        /// 于是一个画布级或宿主级会话恢复出来会凭空要求一个组件。
        /// </summary>
        public TargetScope Scope { get; set; }

        public TargetRef LastTarget { get; set; } = new TargetRef();
        public DateTimeOffset UpdatedAt { get; set; }
        public int Version { get; set; }
    }
}
