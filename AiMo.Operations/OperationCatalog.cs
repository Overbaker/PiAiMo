// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Operations
{
    /// <summary>已绑定参数、待执行的一次操作。</summary>
    public sealed class PreparedOperation<TContext>
    {
        public PreparedOperation(OperationDescriptor descriptor, Func<TContext, object> invoke)
        {
            Descriptor = descriptor;
            Invoke = invoke;
        }

        public OperationDescriptor Descriptor { get; }

        /// <summary>参数已在 <see cref="OperationCatalog{TContext}.Prepare"/> 里绑好并闭包进来。</summary>
        public Func<TContext, object> Invoke { get; }
    }

    /// <summary>目录解析失败。<see cref="Code"/> 是稳定错误码。</summary>
    public sealed class OperationLookupException : Exception
    {
        public OperationLookupException(string code, string message) : base(message) => Code = code;
        public string Code { get; }
    }

    /// <summary>
    /// 操作目录:按**精确序数** <c>(name, version)</c> 注册与解析。
    ///
    /// 无别名、无大小写折叠、无版本范围、无隐式 latest —— 任何一条都会让「调用方以为在调 A、
    /// 实际调到 B」成为可能,而操作是会改用户文档的。重复注册直接抛,插件初始化即失败。
    /// </summary>
    public sealed class OperationCatalog<TContext>
    {
        readonly Dictionary<string, Registration> registrations = new Dictionary<string, Registration>(StringComparer.Ordinal);

        sealed class Registration
        {
            public OperationDescriptor Descriptor = new OperationDescriptor();
            public Func<JObject?, Func<TContext, object>> Bind = _ => _ => new object();
        }

        public void Register<TParameters, TResult>(
            string name, string version, TargetScopeSelector scope, OperationMutability mutability,
            Func<TContext, TParameters, TResult> handler)
            where TParameters : class, new()
        {
            if (handler == null) throw new ArgumentNullException(nameof(handler));

            var descriptor = new OperationDescriptor
            {
                Name = name,
                Version = version,
                Scope = scope.Scope,
                Mutability = mutability,
                ParameterSchema = OperationSchema.Generate(typeof(TParameters)),
                ResultSchema = OperationSchema.Generate(typeof(TResult)),
            };
            descriptor.SchemaHash = OperationSchema.Hash(descriptor.ParameterSchema, descriptor.ResultSchema);

            if (registrations.ContainsKey(descriptor.Key))
            {
                throw new InvalidOperationException($"Duplicate operation registration: {descriptor.Key}");
            }
            AssertRequiredMatchesRefusal(descriptor.Key, typeof(TParameters), descriptor.ParameterSchema);
            registrations[descriptor.Key] = new Registration
            {
                Descriptor = descriptor,
                Bind = parameters =>
                {
                    TParameters bound = OperationBinding.Bind<TParameters>(parameters);
                    return context => handler(context, bound)!;
                },
            };
        }

        /// <summary>
        /// host-integration 9.1 V1 / H5, asserted over the whole live registry: an operation's published top-level
        /// <c>required</c> set SHALL equal the set of fields the binder refuses when absent. Checked for every
        /// registration, like the duplicate-key rule, so a catalog that would advertise one surface and accept
        /// another fails at plugin load instead of at the first caller that trusted the schema.
        /// </summary>
        static void AssertRequiredMatchesRefusal(string key, Type parameterType, string parameterSchema)
        {
            JToken? listed = JObject.Parse(parameterSchema)["required"];
            string[] required = listed == null
                ? Array.Empty<string>()
                : listed.Values<string>().Select(x => x ?? "").OrderBy(x => x, StringComparer.Ordinal).ToArray();
            string[] refused = OperationBinding.RefusedWhenMissing(parameterType)
                .OrderBy(x => x, StringComparer.Ordinal).ToArray();
            if (!required.SequenceEqual(refused, StringComparer.Ordinal))
            {
                throw new InvalidOperationException(
                    $"{key}: schema required [{string.Join(", ", required)}] differs from the fields the binder "
                        + $"refuses when missing [{string.Join(", ", refused)}].");
            }
        }

        /// <summary>解析 + 绑定。任何失败都发生在这里 —— 也就是碰宿主 API 之前。</summary>
        public PreparedOperation<TContext> Prepare(string name, string version, JObject? parameters)
        {
            string key = (name ?? "") + "@" + (version ?? "");
            if (!registrations.TryGetValue(key, out Registration registration))
            {
                bool nameExists = registrations.Values.Any(r =>
                    string.Equals(r.Descriptor.Name, name, StringComparison.Ordinal));
                throw nameExists
                    ? new OperationLookupException(Execution.SkillErrorCodes.OperationVersionUnsupported,
                        $"Operation '{name}' has no version '{version}'.")
                    : new OperationLookupException(Execution.SkillErrorCodes.OperationNotFound,
                        $"No operation named '{name}'.");
            }

            try
            {
                return new PreparedOperation<TContext>(registration.Descriptor, registration.Bind(parameters));
            }
            catch (OperationBindingException ex)
            {
                throw new OperationLookupException(Execution.SkillErrorCodes.InvalidOperationParameters, ex.Message);
            }
        }

        /// <summary>能力自描述:活体注册的确定性投影。增删注册自动改变输出与哈希。</summary>
        public CapabilityCatalog Describe()
        {
            OperationDescriptor[] ordered = registrations.Values
                .Select(r => r.Descriptor)
                .OrderBy(d => d.Scope)
                .ThenBy(d => d.Name, StringComparer.Ordinal)
                .ThenBy(d => d.Version, StringComparer.Ordinal)
                .ToArray();

            return new CapabilityCatalog
            {
                Operations = ordered,
                CatalogHash = OperationSchema.Hash(ordered.Select(OperationSchema.DispatchFingerprint).ToArray()),
            };
        }

        public int Count => registrations.Count;
    }

    /// <summary>注册时声明的目标层级。包一层避免与 <c>TargetScope</c> 的位置参数混淆。</summary>
    public readonly struct TargetScopeSelector
    {
        TargetScopeSelector(Targeting.TargetScope scope) => Scope = scope;

        public Targeting.TargetScope Scope { get; }

        public static TargetScopeSelector Host => new TargetScopeSelector(Targeting.TargetScope.Host);
        public static TargetScopeSelector RhinoDocument => new TargetScopeSelector(Targeting.TargetScope.RhinoDocument);
        public static TargetScopeSelector GhDocument => new TargetScopeSelector(Targeting.TargetScope.GhDocument);
        public static TargetScopeSelector GhComponent => new TargetScopeSelector(Targeting.TargetScope.GhComponent);
    }
}
