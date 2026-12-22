// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Newtonsoft.Json.Serialization;

namespace AiMo.Common.Operations
{
    /// <summary>参数绑定失败。携带稳定码所需的明细,不携带自然语言诊断以外的东西。</summary>
    public sealed class OperationBindingException : Exception
    {
        public OperationBindingException(string message) : base(message) { }
        public OperationBindingException(string message, Exception inner) : base(message, inner) { }
    }

    /// <summary>
    /// 严格参数绑定:<see cref="JObject"/> → 注册时声明的参数 DTO。
    ///
    /// 拒绝面:未知字段、缺必填、禁 null、类型错、非有限数、超限载荷。
    /// 重复键**不在这里**挡:参数到达时已是 <see cref="JObject"/>,而 JObject 根本装不下重复键。
    /// 那道防线在线上 —— <see cref="Transport.ControlJson.Deserialize{T}"/> 对原始帧递归查重,
    /// 因此嵌在 parameters 里的重复键在解出 JObject 之前就已被拒。
    /// **绑定必须发生在取目标 / 入队 / 取 lease 之前** —— 一个参数都填错的请求不该先去占住用户的文档。
    /// </summary>
    /// <summary>
    /// 参数的**语义**校验。
    ///
    /// 反序列化只保证得了结构——类型对不对、必填有没有、数字是不是有限。
    /// 保证不了"这个路径必须完全限定"这类规则，而那类失败同样是**参数不合法**，
    /// 不该拖到 handler 里抛出去 —— <c>OperationHost</c> 会把 handler 的任何异常一律记成
    /// <c>OperationExecutionFailed</c>，于是"你传的路径不对"在报告里变成"这个操作执行失败了"，
    /// 调用方无从知道该改参数还是该重试。
    ///
    /// 实现这个接口，校验就发生在**绑定阶段**——也就是碰宿主 API 与文件系统之前。
    /// </summary>
    public interface IValidatableParameters
    {
        void Validate();
    }

    public static class OperationBinding
    {
        /// <summary>参数载荷上限(编码后字节)。超限说明调用方在用参数传数据,应该换别的操作。</summary>
        public const int MaxParametersBytes = 4 * 1024 * 1024;

        public static T Bind<T>(JObject? parameters) where T : class, new()
        {
            JObject payload = parameters ?? new JObject();
            string json = payload.ToString(Formatting.None);

            if (System.Text.Encoding.UTF8.GetByteCount(json) > MaxParametersBytes)
            {
                throw new OperationBindingException(
                    $"Parameters exceed the {MaxParametersBytes} byte limit.");
            }
            T bound;
            try
            {
                bound = JsonConvert.DeserializeObject<T>(json, BindingSettings())
                    ?? throw new OperationBindingException("Parameters deserialized to null.");
            }
            catch (JsonException ex)
            {
                throw new OperationBindingException(ex.Message, ex);
            }

            RejectNonFiniteNumbers(payload);

            try
            {
                ValidateGraph(bound, new HashSet<object>(ReferenceIdentityComparer.Instance));
            }
            catch (Exception ex)
            {
                throw new OperationBindingException(ex.Message, ex);
            }

            return bound;
        }

        /// <summary>
        /// The control JSON settings plus missing-field refusal. Before 2026-09-25 a missing non-nullable value field
        /// bound silently to its CLR default (0 / false / Guid.Empty) while the schema called it <c>required</c>
        /// (the operation-parameter-surface finding): <c>create_object</c> "required" Radius and Height for a point,
        /// yet a caller omitting them got 0 without an error. Now the binder refuses exactly the fields the schema
        /// lists, at every nesting level (<see cref="OperationSchema.IsRequiredProperty"/>).
        /// </summary>
        static JsonSerializerSettings BindingSettings()
        {
            JsonSerializerSettings settings = Transport.ControlJson.Settings;
            settings.ContractResolver = RequiredFieldContractResolver.Instance;
            return settings;
        }

        /// <summary>
        /// The top-level parameter fields whose absence the binder refuses, observed by binding (not derived from the
        /// schema): one probe payload holds every schema-required field with a type-valid placeholder, then each
        /// field is left out in turn. <see cref="OperationCatalog{TContext}"/> asserts at registration that this set
        /// equals the schema's top-level <c>required</c> list for every operation (host-integration 9.1 V1), so a
        /// catalog whose published required set differs from what it refuses cannot load.
        ///
        /// Only deserialization runs here: <see cref="IValidatableParameters"/> rules (paths, conditional fields)
        /// are semantic checks with their own messages, not missing-field refusals.
        /// </summary>
        public static IReadOnlyCollection<string> RefusedWhenMissing(Type parameterType)
        {
            if (parameterType == null) throw new ArgumentNullException(nameof(parameterType));

            PropertyInfo[] properties = parameterType
                .GetProperties(BindingFlags.Public | BindingFlags.Instance)
                .Where(p => p.CanRead && p.CanWrite)
                .OrderBy(p => p.Name, StringComparer.Ordinal)
                .ToArray();
            var complete = new JObject();
            foreach (PropertyInfo property in properties.Where(OperationSchema.IsRequiredProperty))
            {
                complete[property.Name] = Placeholder(property.PropertyType, new HashSet<Type>());
            }
            if (!Binds(parameterType, complete, out string detail))
            {
                throw new InvalidOperationException(
                    $"{parameterType.Name}: a payload carrying every required field does not bind ({detail}).");
            }

            var refused = new List<string>();
            foreach (PropertyInfo property in properties)
            {
                var without = (JObject)complete.DeepClone();
                without.Remove(property.Name);
                if (!Binds(parameterType, without, out _)) refused.Add(property.Name);
            }
            return refused;
        }

        static bool Binds(Type type, JObject payload, out string detail)
        {
            detail = "";
            try
            {
                JsonConvert.DeserializeObject(payload.ToString(Formatting.None), type, BindingSettings());
                return true;
            }
            catch (JsonException ex)
            {
                detail = ex.Message;
                return false;
            }
        }

        /// <summary>A type-valid JSON value for a required (value-type) field; only its shape matters to the probe.</summary>
        static JToken Placeholder(Type type, HashSet<Type> visiting)
        {
            Type t = Nullable.GetUnderlyingType(type) ?? type;
            if (t == typeof(bool)) return new JValue(false);
            if (t == typeof(Guid)) return new JValue(Guid.Empty.ToString());
            if (t == typeof(string)) return new JValue("");
            if (t == typeof(DateTime) || t == typeof(DateTimeOffset)) return new JValue("2000-01-01T00:00:00Z");
            if (t.IsEnum) return new JValue(Enum.GetNames(t).OrderBy(x => x, StringComparer.Ordinal).First());
            if (t.IsPrimitive || t == typeof(decimal)) return new JValue(0);
            // A struct with fields of its own: fill its required members the same way.
            var nested = new JObject();
            if (!visiting.Add(t)) return nested;
            foreach (PropertyInfo property in t.GetProperties(BindingFlags.Public | BindingFlags.Instance)
                         .Where(OperationSchema.IsRequiredProperty))
            {
                nested[property.Name] = Placeholder(property.PropertyType, visiting);
            }
            visiting.Remove(t);
            return nested;
        }

        /// <summary>
        /// 递归校验:根 DTO **以及它下面每一个** <see cref="IValidatableParameters"/>。
        ///
        /// 只校验根是不够的 —— 像 <c>ObjectAttributesPatch</c> 这种可复用片段永远是嵌套的,
        /// 若要求每个外层参数 DTO 记得转调,那就等于「漏掉的那一个」迟早会出现,
        /// 而它的表现是一条校验**静默不生效**。放在这个咽喉点,谁都漏不掉。
        ///
        /// 用引用相等做环保护:DTO 可能重写 <c>Equals</c>,按值去重会把两个内容相同但各自独立的
        /// 节点当成一个,于是其中一个的校验被跳过。
        /// </summary>
        static void ValidateGraph(object? node, HashSet<object> seen)
        {
            if (node == null || node is string) return;
            if (node is IValidatableParameters validatable) validatable.Validate();

            // 值类型一律当叶子,**不下钻它的属性**。两个原因叠在一起会直接杀进程:
            // 装箱后每次都是新引用,所以下面那个引用相等的环保护对它们根本不生效;
            // 而它们又常有自返属性 —— `DateTime.Date` 的类型就是 `DateTime`。
            // `OperationSchema` 早已把 DateTime/DateTimeOffset 当合法标量公布,
            // 于是任何带时间戳字段的 DTO 一绑定就是 StackOverflowException,而它不可捕获。
            if (node.GetType().IsValueType) return;

            if (!seen.Add(node)) return;

            if (node is System.Collections.IEnumerable items)
            {
                foreach (object? item in items) ValidateGraph(item, seen);
                return;
            }

            foreach (PropertyInfo property in node.GetType()
                         .GetProperties(BindingFlags.Public | BindingFlags.Instance))
            {
                if (!property.CanRead || property.GetIndexParameters().Length > 0) continue;
                ValidateGraph(property.GetValue(node), seen);
            }
        }

        /// <summary>
        /// NaN / Infinity 一律拒绝。它们能通过反序列化并一路走到几何 API,在那里的表现是
        /// 「几何静默变成无效」而不是「参数不合法」—— 那种失败极难从报告里回溯到输入。
        /// </summary>
        static void RejectNonFiniteNumbers(JToken token)
        {
            if (token.Type == JTokenType.Float)
            {
                double value = token.Value<double>();
                if (double.IsNaN(value) || double.IsInfinity(value))
                {
                    throw new OperationBindingException($"Parameter '{token.Path}' is not a finite number.");
                }
                return;
            }
            foreach (JToken child in token.Children())
            {
                RejectNonFiniteNumbers(child);
            }
        }
    }

    /// <summary>
    /// Marks every property that <see cref="OperationSchema.IsRequiredProperty"/> calls required as
    /// <see cref="Required.Always"/>, so Newtonsoft refuses the payload when it is absent. Shared instance: the
    /// resolver caches contracts per type and <see cref="DefaultContractResolver"/> is safe for concurrent use.
    /// </summary>
    sealed class RequiredFieldContractResolver : DefaultContractResolver
    {
        public static readonly RequiredFieldContractResolver Instance = new RequiredFieldContractResolver();

        RequiredFieldContractResolver() { }

        protected override JsonProperty CreateProperty(MemberInfo member, MemberSerialization memberSerialization)
        {
            JsonProperty property = base.CreateProperty(member, memberSerialization);
            // An ignored member is never read, so it cannot be refused; if the schema lists it anyway the catalog's
            // registration check reports the divergence instead of this resolver hiding it.
            if (!property.Ignored && member is PropertyInfo info && OperationSchema.IsRequiredProperty(info))
            {
                property.Required = Required.Always;
            }
            return property;
        }
    }

    /// <summary>
    /// 按**引用**比较的相等器。
    ///
    /// 不用 BCL 的 <c>ReferenceEqualityComparer</c>：那是 .NET 5+ 才有的类型，
    /// 而契约层要多目标到 net48（Rhino 7 只跑 .NET Framework 4.8）。
    /// 这里的语义与它逐字相同 —— 环保护必须按引用去重：DTO 可能重写 <c>Equals</c>，
    /// 按值去重会把两个内容相同但各自独立的节点当成一个，于是其中一个的校验被跳过。
    /// </summary>
    sealed class ReferenceIdentityComparer : IEqualityComparer<object>
    {
        public static readonly ReferenceIdentityComparer Instance = new ReferenceIdentityComparer();

        ReferenceIdentityComparer() { }

        public new bool Equals(object x, object y) => ReferenceEquals(x, y);

        public int GetHashCode(object obj) => System.Runtime.CompilerServices.RuntimeHelpers.GetHashCode(obj);
    }
}
