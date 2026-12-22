// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Transport
{
    /// <summary>
    /// 一次**进程存在**的身份。进程首次取用时铸造一个 128-bit 随机值,此后进程内恒定;
    /// 同一进程里的 Rhino 插件与 GH 插件共享它。
    ///
    /// **不得由 PID 派生。** 操作系统会复用 PID:Rhino 退出后另一个无关进程可能拿到同一个 PID,
    /// 若身份由 PID 派生,一个陈旧的 handle 会指向那个无关进程**且校验通过**。PID 仍然作为
    /// 发现输出里的一个字段呈现(便于对着任务管理器排查),但不进身份、不进任何校验。
    /// </summary>
    public static class HostInstanceIdentity
    {
        static readonly Guid current = Guid.NewGuid();

        /// <summary>本进程的完整身份。校验一律用它,不用短形式。</summary>
        public static Guid Current => current;

        /// <summary>本进程身份的短形式,用于管道名与 handle。</summary>
        public static string CurrentShort => ShortId.Of(current);
    }
}
