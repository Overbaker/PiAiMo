// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 一次 run 的撤销检查点信息。块C 每个 mutating run 用 BeginUndoRecord/EndUndoRecord 包裹;
    /// 无法保证撤销(如 GH 原生 undo 不可靠)时 <see cref="Complete"/> = false。
    /// </summary>
    public sealed class UndoInfo
    {
        public Guid RunId { get; set; }

        /// <summary>是否存在一个已关闭、可一步撤销该 run 副作用的 checkpoint。</summary>
        public bool Complete { get; set; }

        public string Label { get; set; } = "";
    }
}
