// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Common.Execution
{
    /// <summary>
    /// 执行宿主所在的 .NET 运行时代次。
    ///
    /// **它存在的理由是一条编译期/运行期同源约束**:脚本由 Router(进程外, .NET 8)编译，
    /// 却要装载进宿主进程。编译时给的核心 BCL 引用集必须来自**宿主那一代**，
    /// 而不是 Router 自己那一代 —— 否则症状是「编译全绿、装载才炸」，且错因指向别处
    /// (net48 的 mscorlib 与 net8 的 RhinoCommon 混编 → CS0012，2026-07-26 已实测过一次反向的版本)。
    ///
    /// <see cref="Unknown"/> 不是占位:**旧宿主不上报这两个新字段时就是它**。
    /// 协议版本刻意不为此上调 —— 那样会让新旧两端直接互相拒绝，而正确的降级是
    /// 「Rhino 8 回落 Router 自己的引用集(同代，可用)并记录诊断；Rhino 7 以稳定错误码失败」。
    /// </summary>
    public enum HostRuntimeFlavor
    {
        /// <summary>宿主未上报。旧版宿主握手即此值，不得当作「不重要」处理。</summary>
        Unknown = 0,

        /// <summary>.NET Framework 4.8 —— Rhino 7。</summary>
        NetFramework48 = 1,

        /// <summary>.NET 8 (CoreCLR) —— Rhino 8。</summary>
        NetCore8 = 2,
    }
}
