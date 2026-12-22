// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Grasshopper;
using Grasshopper.Kernel;
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>
    /// 组件目录查询(4 条)。这一组**只读 Grasshopper 的组件服务器**,不碰画布 ——
    /// 于是它们在任何画布上给出的答案都一样,也不需要世代。
    ///
    /// host-integration 9.3:批量孪生 <c>gh_batch_search_components</c> / <c>gh_batch_get_component_type_info</c>
    /// 已退役。官方基线(mcneel/RhinoMCP b0e3f486)只有单条的 search / describe,批量版既无对等物、
    /// 也写不出 <c>Sequence</c> 之外的理由:一次 <c>Sequence</c> 调用跑 N 步单条查询,往返数同样是 1。
    /// </summary>
    sealed class GhComponentCatalogOperations : OperationGroup<GhOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.GhDocument;

        // —— 参数 / 结果 ——

        public sealed class NoParameters
        {
        }

        public sealed class SearchParameters
        {
            public string Query { get; set; } = "";
            public string Category { get; set; } = "";
            public PageRequest? Page { get; set; }
        }

        public sealed class ComponentTypeInfo
        {
            public Guid ComponentGuid { get; set; }
            public string Name { get; set; } = "";
            public string NickName { get; set; } = "";
            public string Category { get; set; } = "";
            public string SubCategory { get; set; } = "";
            public string Description { get; set; } = "";
            public string[] InputNames { get; set; } = Array.Empty<string>();
            public string[] OutputNames { get; set; } = Array.Empty<string>();
        }

        public sealed class SearchResult
        {
            public ComponentTypeInfo[] Components { get; set; } = Array.Empty<ComponentTypeInfo>();
            public int TotalCount { get; set; }
            public bool Truncated { get; set; }
        }

        public sealed class CategoriesResult
        {
            public string[] Categories { get; set; } = Array.Empty<string>();
            public int Count { get; set; }
        }

        public sealed class TypeInfoParameters
        {
            /// <summary>组件类型 GUID。给了就精确取,忽略 <see cref="Name"/>。Optional: name the type by one or the other.</summary>
            public Guid? ComponentGuid { get; set; }

            /// <summary>按精确名称取(不区分大小写)。同名多个即失败,不猜一个。</summary>
            public string Name { get; set; } = "";
        }

        // —— 注册 ——

        protected override void Register()
        {
            Add<SearchParameters, SearchResult>(
                "gh_search_components", "1.0.0", OperationMutability.ReadOnly,
                (context, parameters) => Search(context, parameters));

            Add<NoParameters, CategoriesResult>(
                "gh_list_component_categories", "1.0.0", OperationMutability.ReadOnly,
                (context, _) =>
                {
                    string[] categories = Proxies()
                        .Select(p => p.Desc.Category ?? "")
                        .Where(x => x.Length > 0)
                        .Distinct(StringComparer.Ordinal)
                        .OrderBy(x => x, StringComparer.Ordinal)
                        .ToArray();
                    return new CategoriesResult { Categories = categories, Count = categories.Length };
                });

            Add<SearchParameters, SearchResult>(
                "gh_get_available_components", "1.0.0", OperationMutability.ReadOnly,
                (context, parameters) => Search(context, parameters));

            Add<TypeInfoParameters, ComponentTypeInfo>(
                "gh_get_component_type_info", "1.1.0", OperationMutability.ReadOnly,
                (context, parameters) => Describe(RequireProxy(parameters)));

        }

        // —— 实现 ——

        static IEnumerable<IGH_ObjectProxy> Proxies() =>
            Instances.ComponentServer.ObjectProxies.Where(p => p?.Desc != null);

        static SearchResult Search(GhOperationContext context, SearchParameters parameters)
        {
            IGH_ObjectProxy[] all = Proxies()
                .Where(p => Matches(p, parameters))
                .OrderBy(p => p.Desc.Name, StringComparer.Ordinal)
                .ToArray();

            int offset = Math.Max(0, parameters.Page?.Offset ?? 0);
            int limit = parameters.Page?.Limit > 0 ? parameters.Page.Limit : CommonOperationDtos.DefaultPageSize;

            return new SearchResult
            {
                TotalCount = all.Length,
                Truncated = offset + limit < all.Length,
                Components = all.Skip(offset).Take(limit).Select(Describe).ToArray(),
            };
        }

        static bool Matches(IGH_ObjectProxy proxy, SearchParameters parameters)
        {
            if (!string.IsNullOrEmpty(parameters.Category)
                && !string.Equals(proxy.Desc.Category, parameters.Category, StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
            if (string.IsNullOrEmpty(parameters.Query)) return true;

            return Contains(proxy.Desc.Name, parameters.Query)
                || Contains(proxy.Desc.NickName, parameters.Query)
                || Contains(proxy.Desc.Description, parameters.Query);
        }

        static bool Contains(string text, string query) =>
            !string.IsNullOrEmpty(text) && text.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0;

        /// <summary>
        /// 精确取一个类型。**同名多个即失败** —— 装了多个插件时重名很常见,
        /// 「返回第一个」会让调用方以为拿到了它想要的那个,直到画布上出现一个完全陌生的组件。
        /// </summary>
        static IGH_ObjectProxy RequireProxy(TypeInfoParameters parameters)
        {
            if (parameters.ComponentGuid is Guid componentGuid && componentGuid != Guid.Empty)
            {
                IGH_ObjectProxy proxy = Instances.ComponentServer.EmitObjectProxy(componentGuid);
                if (proxy == null)
                {
                    throw new ArgumentException($"No component type with guid {componentGuid}.");
                }
                return proxy;
            }
            if (string.IsNullOrWhiteSpace(parameters.Name))
            {
                throw new ArgumentException("Provide either 'componentGuid' or 'name'.");
            }

            IGH_ObjectProxy[] matches = Proxies()
                .Where(p => string.Equals(p.Desc.Name, parameters.Name, StringComparison.OrdinalIgnoreCase))
                .ToArray();
            if (matches.Length == 0)
            {
                throw new ArgumentException($"No component type named '{parameters.Name}'.");
            }
            if (matches.Length > 1)
            {
                throw new ArgumentException(
                    $"'{parameters.Name}' matches {matches.Length} component types; pass 'componentGuid' to disambiguate: "
                    + string.Join(", ", matches.Select(p => $"{p.Desc.Category}/{p.Guid}")));
            }
            return matches[0];
        }

        static ComponentTypeInfo Describe(IGH_ObjectProxy proxy)
        {
            var info = new ComponentTypeInfo
            {
                ComponentGuid = proxy.Guid,
                Name = proxy.Desc.Name ?? "",
                NickName = proxy.Desc.NickName ?? "",
                Category = proxy.Desc.Category ?? "",
                SubCategory = proxy.Desc.SubCategory ?? "",
                Description = proxy.Desc.Description ?? "",
            };

            // 端口名只能从**实例**上读到。造一个临时实例、读完即弃:它从不进任何画布。
            if (Instances.ComponentServer.EmitObject(proxy.Guid) is IGH_Component sample)
            {
                info.InputNames = sample.Params.Input.Select(p => p.Name ?? "").ToArray();
                info.OutputNames = sample.Params.Output.Select(p => p.Name ?? "").ToArray();
            }
            return info;
        }
    }
}
