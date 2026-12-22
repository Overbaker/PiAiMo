// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Operations
{
    /// <summary>
    /// 由**分派实际使用的那个 DTO 类型**确定性生成 JSON Schema(draft 2020-12)。
    ///
    /// 关键在「同一个类型」:schema 与绑定共用一处真相,所以文档不可能与受理面漂移 ——
    /// 本仓已经吃过一次「手写清单必然漂移」的亏。<c>additionalProperties</c> 恒 false,
    /// 与绑定期拒绝未知字段的行为一致。
    ///
    /// **该恒 false 有且只有 map 一个例外**:字典的开放键正是它的语义,写成 false 或写成数组
    /// 都会让公布的形状与实际受理的形状对不上 —— 绑定器(Newtonsoft)一直按 object-map 收字典,
    /// 是 schema 这边曾经把它描述成数组。别照着「恒 false」把 map 分支改回去。
    /// </summary>
    public static class OperationSchema
    {
        public static string Generate(Type type)
        {
            return Describe(type, new HashSet<Type>()).ToString(Newtonsoft.Json.Formatting.None);
        }

        public static string Hash(params string[] parts)
        {
            using SHA256 sha = SHA256.Create();
            byte[] digest = sha.ComputeHash(Encoding.UTF8.GetBytes(string.Join("\0", parts)));
            var text = new StringBuilder(digest.Length * 2);
            foreach (byte b in digest) text.Append(b.ToString("x2", CultureInfo.InvariantCulture));
            return text.ToString();
        }

        /// <summary>
        /// 一条算子的**分派指纹**：覆盖每一个会影响「这次调用怎么被受理与执行」的字段。
        ///
        /// 🔴 **存在的理由是一个版本门槛的洞**（2026-08-31 实测）：`CatalogHash` 此前算的是
        /// <c>Key + ":" + SchemaHash</c>，而 <c>Key = Name@Version</c>、<c>SchemaHash</c> 只含参数与结果 schema。
        /// 于是一条算子从 <c>ReadOnly</c> 变 <c>Mutating</c>、或从 <c>RhinoDocument</c> 变 <c>GhDocument</c>，
        /// **目录哈希纹丝不动** —— 门槛对「破坏性变更」失明，而那恰恰是最该被拦住的一类。
        ///
        /// 返回的是**定长十六进制哈希**而不是拼接串：外层 <see cref="Hash(string[])"/> 用 <c>\0</c> 连接，
        /// 若这里返回带分隔符的拼接串，两层分隔就会歧义（同一个教训见 <c>CompilationCacheKey</c>：
        /// 字符串拼接下 <c>("ab","c")</c> 与 <c>("a","bc")</c> 会撞成同一个键）。十六进制里不含 <c>\0</c>，故无歧义。
        ///
        /// <c>SchemaHash</c> 保持它文档化的含义（只含 schema），**不在这里被拓宽** ——
        /// 它是逐条算子的 schema 身份，与「整份目录变没变」是两个问题。
        /// </summary>
        public static string DispatchFingerprint(OperationDescriptor descriptor)
        {
            if (descriptor == null) throw new ArgumentNullException(nameof(descriptor));
            return Hash(
                descriptor.Name ?? "",
                descriptor.Version ?? "",
                descriptor.Scope.ToString(),
                descriptor.Mutability.ToString(),
                descriptor.TargetKind ?? "",
                descriptor.SchemaHash ?? "");
        }

        static JObject Describe(Type type, HashSet<Type> visiting)
        {
            Type underlying = Nullable.GetUnderlyingType(type) ?? type;

            if (underlying == typeof(string) || underlying == typeof(Guid)) return Scalar("string");
            if (underlying == typeof(bool)) return Scalar("boolean");
            if (underlying == typeof(int) || underlying == typeof(long)) return Scalar("integer");
            if (underlying == typeof(double) || underlying == typeof(float) || underlying == typeof(decimal)) return Scalar("number");
            if (underlying == typeof(DateTimeOffset) || underlying == typeof(DateTime)) return Scalar("string");
            if (underlying.IsEnum)
            {
                var schema = Scalar("string");
                schema["enum"] = new JArray(Enum.GetNames(underlying).OrderBy(x => x, StringComparer.Ordinal).Cast<object>().ToArray());
                return schema;
            }
            // 字典必须挡在 IEnumerable 之前 —— 它也实现 IEnumerable,落进下面那支就会被描述成
            // 「值类型的数组」,而绑定器收的是 object-map。两边对同一 payload 给出相反判断。
            Type[]? map = MapArguments(underlying);
            if (map != null)
            {
                if (map[0] != typeof(string))
                {
                    throw new NotSupportedException(
                        $"dictionary keyed on '{map[0].Name}'; JSON object keys can only be strings.");
                }
                // 值类型的递归也要过哨兵。`class SelfMap : Dictionary<string, SelfMap>` 这种形状
                // 会让本分支自己调自己:字典类型本身既是外层又是值。而 StackOverflowException
                // 在 .NET 上**不可捕获、直接结束进程**,且 Generate 跑在插件注册期 —— 那是崩 Rhino,
                // 不是抛一个能被报告的异常。
                if (!visiting.Add(underlying))
                {
                    return new JObject { ["type"] = "object" };
                }
                JObject value = Describe(map[1], visiting);
                visiting.Remove(underlying);
                return new JObject { ["type"] = "object", ["additionalProperties"] = value };
            }

            if (underlying != typeof(string) && typeof(IEnumerable).IsAssignableFrom(underlying))
            {
                Type element = underlying.IsArray
                    ? underlying.GetElementType()!
                    : underlying.GetGenericArguments().FirstOrDefault() ?? typeof(string);
                return new JObject { ["type"] = "array", ["items"] = Describe(element, visiting) };
            }

            // 递归类型:退化为无约束对象而不是无限展开。
            if (!visiting.Add(underlying))
            {
                return new JObject { ["type"] = "object" };
            }

            var properties = new JObject();
            var required = new List<string>();
            foreach (PropertyInfo property in underlying
                         .GetProperties(BindingFlags.Public | BindingFlags.Instance)
                         .Where(p => p.CanRead && p.CanWrite)
                         .OrderBy(p => p.Name, StringComparer.Ordinal))
            {
                try
                {
                    properties[property.Name] = Describe(property.PropertyType, visiting);
                }
                catch (NotSupportedException ex)
                {
                    // 光说「某个字典的键不是 string」定位不到人;要写清是哪个 DTO 的哪个属性。
                    throw new NotSupportedException($"{underlying.Name}.{property.Name}: {ex.Message}", ex);
                }
                if (IsRequiredProperty(property)) required.Add(property.Name);
            }
            visiting.Remove(underlying);

            var result = new JObject
            {
                ["type"] = "object",
                ["properties"] = properties,
                ["additionalProperties"] = false,
            };
            if (required.Count > 0) result["required"] = new JArray(required.Cast<object>().ToArray());
            return result;
        }

        /// <summary>
        /// 取字典的 (键, 值) 类型;不是字典则 null。
        /// <c>IReadOnlyDictionary</c> 也要认 —— 漏掉它,以它为属性类型的 DTO 就会落回 IEnumerable 分支,
        /// 也就是重新长出「map 被描述成数组」这个缺陷。
        ///
        /// **两个接口分两遍查,先可变后只读**。<c>GetInterfaces()</c> 的顺序由运行时决定、
        /// .NET 明确不保证;一遍扫两个定义的话,同时实现两者且泛型实参不同的类型会随运行时给出不同答案 ——
        /// 而这份 schema 要进 <see cref="Hash"/>,不确定的顺序就是不确定的 CatalogHash。
        /// </summary>
        static Type[]? MapArguments(Type type) =>
            MapArguments(type, typeof(IDictionary<,>)) ?? MapArguments(type, typeof(IReadOnlyDictionary<,>));

        static Type[]? MapArguments(Type type, Type definition)
        {
            foreach (Type candidate in new[] { type }.Concat(type.GetInterfaces()))
            {
                if (candidate.IsGenericType && candidate.GetGenericTypeDefinition() == definition)
                {
                    return candidate.GetGenericArguments();
                }
            }
            return null;
        }

        /// <summary>值类型且非 <c>Nullable&lt;&gt;</c> 即必填;引用类型由 DTO 自己给默认值,视为可选。</summary>
        static bool IsRequired(PropertyInfo property)
        {
            Type t = property.PropertyType;
            return t.IsValueType && Nullable.GetUnderlyingType(t) == null;
        }

        /// <summary>
        /// The single rule for "a missing field is refused" (host-integration 9.1, H5/V1): a public readable and
        /// writable property whose type is a non-nullable value type. The schema's <c>required</c> list and the
        /// binder's missing-field refusal (<c>OperationBinding</c>) both use exactly this predicate, at every nesting
        /// level, so the published <c>required</c> set is the set the binder refuses when absent.
        ///
        /// A semantically optional value field is therefore declared <c>Nullable&lt;&gt;</c>, and the handler maps
        /// null to its documented default: edit operations leave the property unchanged, create operations use the
        /// host default (user decision Q1, 2026-09-25).
        /// </summary>
        public static bool IsRequiredProperty(PropertyInfo property)
        {
            if (property == null) throw new ArgumentNullException(nameof(property));
            return property.CanRead && property.CanWrite && IsRequired(property);
        }

        static JObject Scalar(string type) => new JObject { ["type"] = type };
    }
}
