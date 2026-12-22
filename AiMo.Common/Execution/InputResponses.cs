// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;

namespace AiMo.Common.Execution
{
    /// <summary>带答案的重试所携带的作答。</summary>
    public sealed class InputResponses
    {
        /// <summary>要回答哪一次提问。未知或不匹配 SHALL 得到 <c>InvalidInputResponse</c>。</summary>
        public Guid InputRequestId { get; set; }

        /// <summary>
        /// 按 <see cref="InputQuestion.Key"/> 作答。可为 null —— 线上显式的
        /// <c>"answers": null</c> 会照原样落进来。
        ///
        /// 键的相等语义**必须与传输层一致**(<c>OrdinalIgnoreCase</c>):
        /// <see cref="Transport.ControlJson"/> 把任意深度上仅大小写不同的两个键判成重复键并整帧拒绝。
        /// 这里若用 <c>Ordinal</c>,C# 侧就能构造出一个同时带 <c>layer</c> 与 <c>Layer</c> 的合法对象,
        /// 而它**序列化之后再也读不回来** —— 一个只在过管道时才炸的形状。
        ///
        /// 进请求摘要时按键**规范化后排序**再编码:字典的书写顺序无语义,而键的大小写在这里也无语义
        /// (两者在传输层是同一个键),两处不归一就意味着同一份答案会得到两个不同的身份。
        /// </summary>
        public Dictionary<string, string>? Answers { get; set; } =
            new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    }
}
