// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common
{
    /// <summary>
    /// 身份的短形式:8 位小写 hex。管道名与 target handle 都用它,故它既不属于传输也不属于目标 ——
    /// 放在任一侧都会让另一侧反向依赖对方的命名空间。
    /// </summary>
    public static class ShortId
    {
        public const int Length = 8;

        /// <summary>
        /// 取规范 hex 表示的前 8 个字符,而**不是** <c>ToByteArray()</c> 的前 4 字节 ——
        /// 后者对 Guid 的前三个字段是小端序,于是"前 4 字节"与人在日志里读到的那 8 位并不一致,
        /// 而这种不一致只会在跨端比对时才暴露出来。
        /// </summary>
        public static string Of(Guid id)
        {
            return id.ToString("N").Substring(0, Length);
        }

        public static bool IsValid(string? value)
        {
            if (value == null || value.Length != Length) return false;

            foreach (char c in value)
            {
                bool hex = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
                if (!hex) return false;
            }
            return true;
        }
    }
}
