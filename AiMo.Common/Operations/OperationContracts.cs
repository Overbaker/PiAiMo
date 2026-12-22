// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using AiMo.Common.Targeting;

namespace AiMo.Common.Operations
{
    /// <summary>操作是否改动宿主状态。只读操作不开 undo 记录、不产生 EffectSet。</summary>
    public enum OperationMutability
    {
        ReadOnly = 0,
        Mutating = 1,
    }

    /// <summary>
    /// 一条操作的注册描述。**这就是分派所用的那份数据** —— 能力自描述由它反射生成,
    /// 不存在第二张元数据表可供漂移。
    /// </summary>
    public sealed class OperationDescriptor
    {
        public string Name { get; set; } = "";
        /// <summary>Provider lane. Empty is retained for older catalogs; Host scope alone does not identify a lane.</summary>
        public string TargetKind { get; set; } = "";
        public string Version { get; set; } = "";
        public TargetScope Scope { get; set; }
        public OperationMutability Mutability { get; set; }

        /// <summary>
        /// 参数 DTO 的 JSON Schema(draft 2020-12)。<c>additionalProperties</c> 恒 false,
        /// **map 除外** —— 字典那里它是值类型的 schema,理由见 <see cref="OperationSchema"/>。
        /// </summary>
        public string ParameterSchema { get; set; } = "";
        public string ResultSchema { get; set; } = "";

        /// <summary>两个 schema 的确定性哈希。schema 一变哈希就变,调用方据此判缓存是否过期。</summary>
        public string SchemaHash { get; set; } = "";

        public string Key => Name + "@" + Version;
    }

    /// <summary><c>describe_capabilities</c> 的结果。</summary>
    public sealed class CapabilityCatalog
    {
        public OperationDescriptor[] Operations { get; set; } = Array.Empty<OperationDescriptor>();

        /// <summary>全目录的确定性哈希:任一条目增删改都会变。</summary>
        public string CatalogHash { get; set; } = "";

        /// <summary>
        /// 相对一份旧键名单(<c>name@version</c>),**本快照**里新增了哪些键。
        ///
        /// 放在快照上而不是汇总点上:汇总点只该登记、移除、原子描述当下 ——
        /// 「相对先前」这种时序语义一旦进了它,下一个调用场景就会再塞一个。
        /// 而放在快照实例上,差集与 <see cref="CatalogHash"/> 天然同源:
        /// 两者出自同一个对象,不存在「名单一个时刻、指纹另一个时刻」的缝。
        ///
        /// 按键不按裸名字:目录按 (name, version) 精确注册,只比名字会把
        /// 「新增了同名新版本」判成「什么都没变」。
        /// </summary>
        public string[] NewKeysSince(IEnumerable<string>? knownKeys)
        {
            var known = new HashSet<string>(knownKeys ?? Array.Empty<string>(), StringComparer.Ordinal);
            return Operations
                .Select(d => d.Key)
                .Distinct(StringComparer.Ordinal)
                .Where(key => !known.Contains(key))
                .OrderBy(key => key, StringComparer.Ordinal)
                .ToArray();
        }
    }
}
