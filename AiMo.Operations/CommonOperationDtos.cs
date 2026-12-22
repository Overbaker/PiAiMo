// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Common.Operations
{
    /// <summary>
    /// 跨组复用的参数/结果片段。**只放真的被两组以上用到的东西** —— 单组自用的 DTO 嵌在各自
    /// group 文件里(design §14),否则这里会长成一个什么都往里塞的公共泥潭。
    ///
    /// 约定(design §15):坐标一律世界坐标、目标文档模型单位;容差不给就用文档的绝对/角度容差。
    /// </summary>
    public static class CommonOperationDtos
    {
        /// <summary>批量操作的条目上限。超过说明调用方该分批,而不是让一次调用无限长。</summary>
        public const int BatchItemCap = 1000;

        /// <summary>分页默认返回条数。</summary>
        public const int DefaultPageSize = 500;
    }

    /// <summary>
    /// 三维点/向量。用具名字段而非 <c>double[3]</c>:数组表达不出「必须恰好三个」,
    /// 长度错要到 handler 里才炸,而 schema 上看不出任何约束。
    /// </summary>
    public sealed class Point3
    {
        public double X { get; set; }
        public double Y { get; set; }
        public double Z { get; set; }
    }

    /// <summary>RGBA,各分量 0–255。</summary>
    public sealed class ColorRgba
    {
        public int R { get; set; }
        public int G { get; set; }
        public int B { get; set; }
        public int A { get; set; } = 255;
    }

    /// <summary>容差覆盖。两个字段都 ≤0 表示「用文档的」——不给默认值,免得把文档设置悄悄改掉。</summary>
    public sealed class ToleranceOverride
    {
        public double Absolute { get; set; }
        public double Angle { get; set; }
    }

    /// <summary>分页。<see cref="Limit"/> ≤0 表示用 <see cref="CommonOperationDtos.DefaultPageSize"/>。</summary>
    public sealed class PageRequest
    {
        public int Offset { get; set; }
        public int Limit { get; set; }
    }

    /// <summary>
    /// 对象属性的可写子集。**null 字段 = 不改动(而不是「清空」)** —— 这条不变量对下面的
    /// UserString 两个字段同样成立。
    ///
    /// 删除由 <see cref="DeleteUserStrings"/> **独立表达**,不复用 null 或空字符串:
    /// 空字符串是合法的 UserString 值,占用它就没法写空值了;而让 null 在字典值上改承担删除语义,
    /// 等于在同一个 DTO 里给同一个 null 两种相反的含义。
    /// </summary>
    public sealed class ObjectAttributesPatch : IValidatableParameters
    {
        public string? Name { get; set; }
        public string? Layer { get; set; }
        public ColorRgba? Color { get; set; }
        public bool? Visible { get; set; }

        /// <summary>
        /// 要写入的 UserString 键值。
        ///
        /// **值不得为空串**:Rhino 的 <c>ObjectAttributes.SetUserString(key, "")</c> 根本不存这个键
        /// (2026-08-08 真机实测:写完 <c>GetUserString</c> 回 null、<c>UserStringCount</c> 为 0;
        /// 官方文档只写了 null 会删键,空串是未文档化行为)。接受它就等于报了成功却什么也没写。
        /// 单个空格是能存的 —— 特殊的只有空串。
        /// </summary>
        public Dictionary<string, string>? SetUserStrings { get; set; }

        /// <summary>要删除的 UserString 键。删不存在的键成功且无操作。</summary>
        public string[]? DeleteUserStrings { get; set; }

        /// <summary>
        /// 绑定期校验 —— 也就是碰宿主 API 之前。经 <see cref="OperationBinding.Bind{T}"/> 的
        /// 递归遍历自动触发,不需要外层参数 DTO 记得转调。
        /// </summary>
        public void Validate()
        {
            if (SetUserStrings != null)
            {
                foreach (KeyValuePair<string, string> entry in SetUserStrings)
                {
                    RequireKey(entry.Key, nameof(SetUserStrings));
                    if (string.IsNullOrEmpty(entry.Value))
                    {
                        throw new ArgumentException(
                            $"'{nameof(SetUserStrings)}[{entry.Key}]' must not be null or empty; " +
                            $"the host does not store an empty value, so accepting it would report " +
                            $"success without writing anything. Use '{nameof(DeleteUserStrings)}' to remove a key.");
                    }
                }
                RejectCaseVariants(SetUserStrings.Keys, nameof(SetUserStrings));
            }
            if (DeleteUserStrings != null)
            {
                foreach (string key in DeleteUserStrings) RequireKey(key, nameof(DeleteUserStrings));
            }
            if (SetUserStrings == null || DeleteUserStrings == null) return;

            // 同一个键既设又删,没有任何一种解释是安全的默认 —— 当场拒绝比挑一个顺序好。
            // **按大小写不敏感判相交**:宿主的 UserString 键就是不敏感的(真机实测:先写 `KeyCase`
            // 再写 `keycase`,键集仍是 `['KeyCase']` 且两种拼法读到同一个值),所以 `Set{"Foo"}`
            // 配 `Delete["foo"]` 在 Rhino 里就是同一个键。按 Ordinal 判会把它放行,
            // 而放行的结果取决于执行顺序 —— 那正是这条校验要挡的东西。
            string[] both = DeleteUserStrings
                .Where(k => SetUserStrings.Keys.Contains(k, StringComparer.OrdinalIgnoreCase))
                .OrderBy(x => x, StringComparer.Ordinal)
                .ToArray();
            if (both.Length > 0)
            {
                throw new ArgumentException(
                    $"Key(s) appear in both '{nameof(SetUserStrings)}' and '{nameof(DeleteUserStrings)}': "
                        + string.Join(", ", both));
            }
        }

        /// <summary>
        /// 同一批里出现只差大小写的两个键 —— 在宿主看来它们是同一个,谁赢取决于字典遍历顺序。
        /// 那是个不可复现的结果,当场拒绝。
        /// </summary>
        static void RejectCaseVariants(IEnumerable<string> keys, string field)
        {
            string[] collisions = keys
                .GroupBy(k => k, StringComparer.OrdinalIgnoreCase)
                .Where(g => g.Count() > 1)
                .Select(g => string.Join("/", g.OrderBy(x => x, StringComparer.Ordinal)))
                .OrderBy(x => x, StringComparer.Ordinal)
                .ToArray();
            if (collisions.Length > 0)
            {
                throw new ArgumentException(
                    $"'{field}' contains keys that differ only by case, which the host treats as one key: "
                        + string.Join(", ", collisions));
            }
        }

        /// <summary>
        /// 把 UserString 部分应用到一份键值集上,返回**内容是否真的变了**。
        ///
        /// 宿主侧与测试共用这一处:两处各写一份必然漂移,而漂移的表现是「同一份补丁在真机上
        /// 与在测试里做了不同的事」。返回值要精确 —— 写入与原值相同的值不算变更,
        /// 咽喉点据此决定要不要推进世代。
        /// </summary>
        public bool ApplyUserStrings(IDictionary<string, string> target)
        {
            if (target == null) throw new ArgumentNullException(nameof(target));

            bool changed = false;
            if (SetUserStrings != null)
            {
                foreach (KeyValuePair<string, string> entry in SetUserStrings)
                {
                    if (target.TryGetValue(entry.Key, out string existing)
                        && string.Equals(existing, entry.Value, StringComparison.Ordinal))
                    {
                        continue;
                    }
                    target[entry.Key] = entry.Value;
                    changed = true;
                }
            }
            if (DeleteUserStrings != null)
            {
                // 校验已保证两个集合不相交,所以先设后删与先删后设等价。
                foreach (string key in DeleteUserStrings) changed |= target.Remove(key);
            }
            return changed;
        }

        static void RequireKey(string key, string field)
        {
            if (string.IsNullOrWhiteSpace(key))
            {
                throw new ArgumentException($"'{field}' contains a null, empty or whitespace key.");
            }
        }
    }

    /// <summary>GH 组件端口引用:组件实例 + 端口序号。</summary>
    public sealed class ComponentPortRef
    {
        public Guid ComponentId { get; set; }
        public int PortIndex { get; set; }
    }

    /// <summary>GH 连线:源输出端口 → 目标输入端口。</summary>
    public sealed class GraphEdge
    {
        public ComponentPortRef From { get; set; } = new ComponentPortRef();
        public ComponentPortRef To { get; set; } = new ComponentPortRef();
    }
}
