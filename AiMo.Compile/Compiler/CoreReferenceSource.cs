// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Compile
{
    /// <summary>一次编译的核心 BCL 引用集来自谁。见 <see cref="CompilationContext.CoreReferenceSource"/>。</summary>
    public enum CoreReferenceSource
    {
        /// <summary>宿主经握手上报 —— 唯一正确的来源。</summary>
        Host = 0,

        /// <summary>
        /// 回落到**编译方自己进程**的底座。宿主没上报时才会走到。
        /// 同代宿主(net8)下可用但必须记诊断;跨代(net48)下会编出装不上的 DLL,调用方须拦下。
        /// </summary>
        CompilerProcessFallback = 1,
    }
}
