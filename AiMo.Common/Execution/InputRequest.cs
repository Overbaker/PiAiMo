// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 宿主向调用方提出的一次提问,随 <see cref="ExecutionStatus.InputRequired"/> 报告回传。
    ///
    /// **它不是一个暂停的 run**。抵达 <c>InputRequired</c> 的 run 已经终态、已经把槽位、
    /// 文档租约、undo scope 与连接全部释放 —— 这份 DTO 是它留下的**全部**上下文。
    /// 带答案的重试是一次**新的** run(新 <c>RunId</c> + <c>ContinuationOfRunId</c>),
    /// 而不是把旧的那次唤醒:传输是一请求帧一响应帧后即关闭,跨连接维持续算上下文无从谈起。
    /// </summary>
    public sealed class InputRequest
    {
        /// <summary>这次提问的身份。答案必须原样带回它,否则 <c>InvalidInputResponse</c>。</summary>
        public Guid InputRequestId { get; set; }

        /// <summary>
        /// 可为 null:<c>NullValueHandling.Include</c> 下线上显式的 <c>"questions": null</c>
        /// 会照原样落进来。声明成非空只会给出一种不存在的安全感,读的人反而不设防。
        /// </summary>
        public InputQuestion[]? Questions { get; set; } = Array.Empty<InputQuestion>();

        /// <summary>
        /// 提问的截止时刻(签发后 10 分钟)。过期后作答 <c>InputRequestExpired</c> ——
        /// 不是静默放行:一个十分钟前的答案所依据的文档状态,现在未必还成立。
        /// </summary>
        public DateTimeOffset ExpiresUtc { get; set; }

        /// <summary>
        /// 提问时目标的世代。mutating 操作的重试必须带回它,不符 <c>TargetGenerationMismatch</c>
        /// 并要求重新 preflight —— 否则答案会被应用到一份已经变过的文档上。
        /// 字段与校验现在就做好,但本 change 不对任何 mutating 操作开放提问。
        /// </summary>
        public long TargetGeneration { get; set; }
    }
}
