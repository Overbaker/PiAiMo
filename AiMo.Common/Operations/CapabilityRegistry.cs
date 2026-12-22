// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Common.Operations
{
    /// <summary>
    /// 进程内的能力汇总点。每个插件在加载时把**自己的**目录登记进来,
    /// <c>describe_capabilities</c> 返回全部已登记目录的去重并集。
    ///
    /// 存在的理由:两条 lane 各有一份 <c>OperationCatalog&lt;TContext&gt;</c>,而
    /// <c>describe_capabilities</c> 只注册在 Rhino 那一份里 —— 于是 GH lane 的操作**在运行期无法被发现**
    /// (实测:在 GH 会话上调它得到 <c>OperationNotFound</c>)。调用方没法知道自己能调什么,
    /// 而「照着文档猜」正是这个 change 一开始要消灭的东西。
    ///
    /// **不在 GH 目录里重复注册一条同名操作** —— 那会破坏「每条操作恰好注册一次」,
    /// 也会让上游对等报告多出一条。改成:一条操作,描述所有已加载的目录。
    ///
    /// 可行前提与 <see cref="Targeting.RhinoDocumentIdentityMap"/> 相同:两个插件装进同一个 Rhino 进程、
    /// 加载同一份 AiMo.Common.dll,于是这里的静态状态是真正共享的。
    /// **未加载的插件从不登记,因此绝不会出现在清单里**(task 11.2)。
    /// </summary>
    public static class CapabilityRegistry
    {
        static readonly object Gate = new object();

        // 用 provider 而不是快照:目录是活体的,登记之后仍可能增删,快照会立刻过期。
        static readonly Dictionary<string, Func<CapabilityCatalog>> Providers =
            new Dictionary<string, Func<CapabilityCatalog>>(StringComparer.Ordinal);

        /// <summary>
        /// 登记一份目录。<paramref name="providerKey"/> 用插件名即可;重复登记以最后一次为准
        /// (插件重载时不该留下两份)。
        /// </summary>
        public static void Register(string providerKey, Func<CapabilityCatalog> provider)
        {
            if (string.IsNullOrWhiteSpace(providerKey)) throw new ArgumentException("providerKey is required.", nameof(providerKey));
            if (provider == null) throw new ArgumentNullException(nameof(provider));

            lock (Gate)
            {
                Providers[providerKey] = provider;
            }
        }

        public static bool Unregister(string providerKey)
        {
            lock (Gate)
            {
                return Providers.Remove(providerKey ?? "");
            }
        }

        public static int ProviderCount
        {
            get { lock (Gate) { return Providers.Count; } }
        }

        /// <summary>
        /// 全部已登记目录的**去重并集**,排序与单目录一致(scope → name → version)。
        ///
        /// 去重按 <see cref="OperationDescriptor.Key"/>:同名同版本只留一条。真出现同键不同 schema
        /// 说明两个插件对同一条操作给出了不同的受理面 —— 那是必须被看见的分歧,故**直接抛**,
        /// 而不是随便留一条让调用方按错的 schema 发请求。
        /// </summary>
        /// <summary>
        /// 逐个 provider 描述，而不是并集。发现面要回答的是「**哪条 lane** 处于什么状态」，
        /// 而 <see cref="DescribeAll"/> 的并集恰好把这件事抹掉了 —— 它是为
        /// <c>describe_capabilities</c>（「我总共能做什么」）设计的，不是为发现设计的。
        ///
        /// 一个 provider 抛异常不得毒化整次查询：它自己记为失败，其余照常返回。
        /// </summary>
        public static IReadOnlyList<(string Key, CapabilityCatalog? Catalog)> DescribeEach()
        {
            KeyValuePair<string, Func<CapabilityCatalog>>[] snapshot;
            lock (Gate)
            {
                snapshot = new KeyValuePair<string, Func<CapabilityCatalog>>[Providers.Count];
                ((ICollection<KeyValuePair<string, Func<CapabilityCatalog>>>)Providers).CopyTo(snapshot, 0);
            }

            var result = new List<(string, CapabilityCatalog?)>(snapshot.Length);
            foreach (KeyValuePair<string, Func<CapabilityCatalog>> entry in snapshot)
            {
                CapabilityCatalog? catalog;
                try
                {
                    catalog = entry.Value();
                }
                catch (Exception)
                {
                    catalog = null;
                }
                result.Add((entry.Key, catalog));
            }
            result.Sort((a, b) => string.CompareOrdinal(a.Item1, b.Item1));
            return result;
        }

        /// <summary>
        /// One lane's catalog by provider key (host-integration 12.1, control-plane <c>DescribeLane</c>).
        /// Null when the provider is not registered or fails to describe itself — the same shape as "not loaded",
        /// because the caller's next step is the same.
        /// </summary>
        public static CapabilityCatalog? DescribeLane(string providerKey)
        {
            Func<CapabilityCatalog>? provider;
            lock (Gate)
            {
                if (!Providers.TryGetValue(providerKey ?? "", out provider)) return null;
            }
            try
            {
                return provider();
            }
            catch (Exception)
            {
                return null;
            }
        }

        public static CapabilityCatalog DescribeAll()
        {
            Func<CapabilityCatalog>[] providers;
            lock (Gate)
            {
                providers = Providers.Values.ToArray();
            }

            var byKey = new Dictionary<string, OperationDescriptor>(StringComparer.Ordinal);
            foreach (Func<CapabilityCatalog> provider in providers)
            {
                foreach (OperationDescriptor descriptor in provider().Operations)
                {
                    if (byKey.TryGetValue(descriptor.Key, out OperationDescriptor existing))
                    {
                        if (existing.SchemaHash != descriptor.SchemaHash)
                        {
                            throw new InvalidOperationException(
                                $"Operation '{descriptor.Key}' is registered by two plugins with different schemas.");
                        }
                        continue;
                    }
                    byKey[descriptor.Key] = descriptor;
                }
            }

            OperationDescriptor[] ordered = byKey.Values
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

        /// <summary>
        /// 当前已登记的全部算子键(<c>name@version</c>,去重、序稳定)。
        ///
        /// 用键而不是名字:目录**按 (name, version) 精确注册**,同名不同版本是两条独立的操作。
        /// 只按名字比会把「新增了同名的新版本」判成「什么都没变」——
        /// 而调用方恰恰要靠这个差集知道自己手上那份清单过期了。
        /// </summary>
        public static string[] OperationKeys() =>
            DescribeAll().Operations
                .Select(d => d.Key)
                .Distinct(StringComparer.Ordinal)
                .OrderBy(key => key, StringComparer.Ordinal)
                .ToArray();

    }
}
