// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
#if NETFRAMEWORK
namespace System.Runtime.CompilerServices
{
    /// <summary>
    /// C# 9 的 <c>init</c> 访问器要求编译器能找到这个类型，而 net48 的引用集里没有它。
    /// 缺了它，8 个 <c>init</c> 属性与 1 个 <c>record struct</c> 在 net48 目标上一律 CS0518。
    ///
    /// **是垫片不是功能**：编译器只看类型是否存在，不看内容。放在契约层是因为它是多目标链路的根，
    /// 其余多目标工程经项目引用拿到同一份 —— 每个工程各写一份会撞上"同一类型在多个程序集"的歧义。
    /// </summary>
    internal static class IsExternalInit
    {
    }
}
#endif
