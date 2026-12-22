// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 一次 mutating run 在锁定目标、UI 线程、释放 lease 前捕获的 grounding 快照。
    /// 本 change 只落 <see cref="Summary"/> 模式的字段;selection/canvas 结构与完整 Delta/Full 为阶段4 预留。
    /// </summary>
    public sealed class GroundingSummary
    {
        public string? Target { get; set; }
        public string? Selection { get; set; }
        public string? ActiveView { get; set; }
        public int DocumentObjectCount { get; set; }
        public string? CanvasSummary { get; set; }
        public string Summary { get; set; } = "";
        public string[] Warnings { get; set; } = Array.Empty<string>();
    }
}
