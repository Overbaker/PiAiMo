// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Rhino.DocObjects;
using Rhino.Geometry;
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// 复合条件查询。**只读,不碰选择状态** —— 查询与选择副作用分开,查询结果因而还能喂给
    /// 删除、修改、测量,而不是只能用于 UI 选择。选择仍由 <c>select_objects</c> 承担,且它只吃 id。
    ///
    /// 没有把这些谓词加进 <c>get_objects</c>:那是一条带分页的轻量枚举器,把十类谓词塞进去
    /// 会让它变成查询 DSL,连带把「未知图层名该报错还是该匹配空集」这类语义也改掉,
    /// 而那会波及所有既有调用方。
    /// </summary>
    sealed class ObjectQueryOperations : OperationGroup<RhinoOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.RhinoDocument;

        // —— 参数 / 结果 ——

        /// <summary>谓词**组之间**的组合方式。组内恒为 OR —— 一个对象只有一个名字,组内 AND 没有用例。</summary>
        public enum ObjectFilterMode
        {
            All = 0,
            Any = 1,
        }

        public sealed class QueryObjectsParameters
        {
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();
            public string[] Names { get; set; } = Array.Empty<string>();
            public string[] ObjectTypes { get; set; } = Array.Empty<string>();

            /// <summary>图层全路径。不存在的路径使整次请求失败,而不是匹配空集。</summary>
            public string[] Layers { get; set; } = Array.Empty<string>();

            /// <summary>按**解析后**的显示色比,不按对象字段 —— 否则 ByLayer 的对象对调用方不可预测。</summary>
            public ColorRgba[] Colors { get; set; } = Array.Empty<ColorRgba>();

            /// <summary>材质名或材质 Guid。同样按解析后的材质比,不按材质表序号(序号会随增删整体位移)。</summary>
            public string[] Materials { get; set; } = Array.Empty<string>();

            /// <summary>键值**全部**匹配才算命中。键按宿主语义大小写不敏感。</summary>
            public Dictionary<string, string>? UserStrings { get; set; }

            public bool? Visible { get; set; }
            public bool? Locked { get; set; }
            public bool? Selected { get; set; }

            /// <summary>
            /// 只要块定义里的几何(true)或只要场景对象(false)。
            /// **与 <c>Visible</c> 是两个独立的机制**:块内几何不是「被隐藏」,它本来就不摆在场景里。
            /// 不给 = 两者都要。
            /// </summary>
            public bool? InBlockDefinition { get; set; }

            /// <summary>只要块实例(true)/只要非块实例(false)。不给 = 都要。</summary>
            public bool? IsBlockInstance { get; set; }

            /// <summary>只要在组里的(true)/不在任何组里的(false)。不给 = 都要。</summary>
            public bool? InGroup { get; set; }

            /// <summary>How predicate groups combine. Omitted = <see cref="ObjectFilterMode.All"/>.</summary>
            public ObjectFilterMode? Mode { get; set; }
            public PageRequest? Page { get; set; }

            /// <summary>把 UserString 键值一并带回。默认关。Omitted = false.</summary>
            public bool? IncludeUserStrings { get; set; }

            /// <summary>把几何摘要(长度/面积/体积/质心)一并带回。默认关 —— 它要真算。Omitted = false.</summary>
            public bool? IncludeGeometrySummary { get; set; }
        }

        public sealed class QueriedObject
        {
            public Guid Id { get; set; }
            public string Name { get; set; } = "";
            public string ObjectType { get; set; } = "";
            public string Layer { get; set; } = "";
            public bool Selected { get; set; }

            /// <summary>有效可见性:对象自身未隐藏**且**所在图层打开。谓词 <c>Visible</c> 比的就是它。</summary>
            public bool Visible { get; set; }

            /// <summary>对象自身可见,但图层被关掉了(<c>Layer.IsVisible</c> 已含祖先继承)。</summary>
            public bool HiddenByLayer { get; set; }

            /// <summary>它是**块定义里的几何**,不是场景对象 —— 与「被隐藏」是两回事。</summary>
            public bool InBlockDefinition { get; set; }

            /// <summary>本对象是块实例时,它引用的块定义名。</summary>
            public string BlockName { get; set; } = "";

            /// <summary>所属组个数。组不控制可见性,但决定选中的连带范围。</summary>
            public int GroupCount { get; set; }

            public bool Locked { get; set; }

            public ColorRgba Color { get; set; } = new ColorRgba();

            /// <summary>解释颜色从哪来 —— 否则调用方看到红色却不知道是对象自己的还是跟图层的。</summary>
            public string ColorSource { get; set; } = "";

            public Guid MaterialId { get; set; }
            public string MaterialName { get; set; } = "";
            public string MaterialSource { get; set; } = "";

            public Point3 BoundingBoxMin { get; set; } = new Point3();
            public Point3 BoundingBoxMax { get; set; } = new Point3();

            /// <summary>仅在请求时填充 —— 默认不带,否则大文档的返回体会被元数据撑爆。</summary>
            public Dictionary<string, string> UserStrings { get; set; } = new Dictionary<string, string>();

            /// <summary>仅在请求时填充。与 <c>analyze_objects</c> 同一处实现,不会漂移。</summary>
            public AnalysisSelectionLayerOperations.ObjectMetrics? GeometrySummary { get; set; }
        }

        public sealed class QueryObjectsResult
        {
            public QueriedObject[] Objects { get; set; } = Array.Empty<QueriedObject>();
            public int TotalCount { get; set; }
            public bool Truncated { get; set; }
        }

        // —— 注册 ——

        public sealed class GetObjectsInfoParameters : IValidatableParameters
        {
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();

            /// <summary>一页多少条。≤0 用默认页大小。Omitted = the default page size.</summary>
            public int? Limit { get; set; }

            /// <summary>上一页返回的 <c>NextContinuation</c>。空 = 从头取。</summary>
            public string Continuation { get; set; } = "";

            /// <summary>Omitted = false.</summary>
            public bool? IncludeUserStrings { get; set; }

            /// <summary>Omitted = false.</summary>
            public bool? IncludeGeometrySummary { get; set; }

            /// <summary>重复 id 在绑定期就拒 —— 否则同一个对象会跨页出现两次,而分页语义说不清那算几条。</summary>
            public void Validate()
            {
                string[] duplicates = Ids
                    .GroupBy(x => x).Where(g => g.Count() > 1)
                    .Select(g => g.Key.ToString()).OrderBy(x => x, StringComparer.Ordinal).ToArray();
                if (duplicates.Length > 0)
                {
                    throw new ArgumentException("Duplicate id(s) in 'Ids': " + string.Join(", ", duplicates));
                }
            }
        }

        public sealed class GetObjectsInfoResult
        {
            public QueriedObject[] Objects { get; set; } = Array.Empty<QueriedObject>();

            /// <summary>请求的 id 总数,不是本页条数。</summary>
            public int TotalCount { get; set; }

            /// <summary>还有下一页时非空。取完即为空串 —— 空串是终止条件,不要用条数去猜。</summary>
            public string NextContinuation { get; set; } = "";
        }

        protected override void Register()
        {
            Add<QueryObjectsParameters, QueryObjectsResult>(
                "query_objects", "1.1.0", OperationMutability.ReadOnly, Query);

            Add<GetObjectsInfoParameters, GetObjectsInfoResult>(
                "get_objects_info", "1.1.0", OperationMutability.ReadOnly, GetObjectsInfo);
        }

        /// <summary>
        /// 按 id 批量取详情,**按请求顺序**返回。
        ///
        /// 两条与 <c>get_objects</c> 不同的地方,都是有意的:
        /// 一是**整批 id 先校验**,有一个不存在就整次拒绝 —— 翻到第三页才发现第一页的 id 打错了,
        /// 调用方已经基于前两页做了决定;二是**续页令牌绑定目标世代**,文档在两页之间被改过就拒绝续页,
        /// 而不是安静地把新旧混在一起给出去。
        /// </summary>
        static GetObjectsInfoResult GetObjectsInfo(
            RhinoOperationContext context, GetObjectsInfoParameters parameters)
        {
            string fingerprint = Fingerprint(parameters.Ids);
            long generation = RhinoTargetGenerations.Current(context.Document.RuntimeSerialNumber);
            int offset = ParseContinuation(parameters.Continuation, fingerprint, generation);
            int limit = parameters.Limit > 0 ? parameters.Limit.Value : CommonOperationDtos.DefaultPageSize;

            // 整批校验:先全部解析一遍再取任何一页。context.Require 找不到就抛。
            foreach (Guid id in parameters.Ids)
            {
                context.ThrowIfCancelled();
                context.Require(id);
            }

            QueriedObject[] page = parameters.Ids
                .Skip(offset).Take(limit)
                .Select(id => Describe(
                    context, context.Require(id),
                    parameters.IncludeUserStrings == true, parameters.IncludeGeometrySummary == true))
                .ToArray();

            int next = offset + page.Length;
            return new GetObjectsInfoResult
            {
                Objects = page,
                TotalCount = parameters.Ids.Length,
                NextContinuation = next < parameters.Ids.Length
                    ? string.Join(":", fingerprint, next.ToString(), generation.ToString())
                    : "",
            };
        }

        /// <summary>id 集合的确定性指纹。顺序参与其中 —— 换了顺序就是另一次查询,旧令牌不该还能用。</summary>
        static string Fingerprint(Guid[] ids) =>
            OperationSchema.Hash(ids.Select(x => x.ToString()).ToArray()).Substring(0, 16);

        static int ParseContinuation(string token, string fingerprint, long generation)
        {
            if (string.IsNullOrEmpty(token)) return 0;

            string[] parts = token.Split(':');
            if (parts.Length != 3
                || !string.Equals(parts[0], fingerprint, StringComparison.Ordinal)
                || !int.TryParse(parts[1], out int offset))
            {
                throw new ArgumentException(
                    "'Continuation' does not belong to this id list; re-issue the query without it.");
            }
            if (!long.TryParse(parts[2], out long recorded) || recorded != generation)
            {
                // 静默续读一份已经变了的文档,会让调用方拿到一半旧一半新的结果而毫不知情。
                throw new ArgumentException(
                    $"The target moved on since this page was issued (was generation {parts[2]}, now {generation}); "
                        + "re-issue the query from the start.");
            }
            return offset;
        }

        // —— 实现 ——

        /// <summary>
        /// 名字类谓词**解析后**的形态。拼错的图层名要在扫描之前就炸,而不是安静地返回 0 条 ——
        /// 那是最难被发现的一类错误。解析与匹配拆开,是为了让选择那条路复用同一份判定。
        /// </summary>
        sealed class ResolvedPredicates
        {
            public HashSet<int> Layers = new HashSet<int>();
            public HashSet<Guid> Materials = new HashSet<Guid>();
            public HashSet<Guid> Ids = new HashSet<Guid>();
            public HashSet<string> Names = new HashSet<string>(StringComparer.Ordinal);
            public HashSet<string> Types = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        }

        static ResolvedPredicates Resolve(RhinoOperationContext context, QueryObjectsParameters parameters) =>
            new ResolvedPredicates
            {
                Layers = new HashSet<int>(parameters.Layers.Select(context.RequireLayerIndex)),
                Materials = ResolveMaterials(context, parameters.Materials),
                Ids = new HashSet<Guid>(parameters.Ids),
                Names = new HashSet<string>(parameters.Names, StringComparer.Ordinal),
                Types = new HashSet<string>(parameters.ObjectTypes, StringComparer.OrdinalIgnoreCase),
            };

        /// <summary>
        /// 同一套谓词,**不分页**,回的是宿主对象而不是描述 —— 选择那条路走这里。
        ///
        /// 🔴 选择**不能**改走 <see cref="Query"/>:它在没给 <c>Page</c> 时会套上默认页大小,
        /// 于是「选中所有屋顶」变成「选中前 500 个屋顶」**并且成功返回**。
        /// 静默的部分正确比失败更坏 —— 调用方没有任何迹象可循。
        /// </summary>
        internal static List<RhinoObject> MatchAll(
            RhinoOperationContext context, QueryObjectsParameters parameters)
        {
            ResolvedPredicates resolved = Resolve(context, parameters);
            var matched = new List<RhinoObject>();
            foreach (RhinoObject item in context.AllObjects())
            {
                context.ThrowIfCancelled();
                if (Matches(parameters, Describe(context, item, false, false), resolved, item))
                {
                    matched.Add(item);
                }
            }
            return matched;
        }

        static QueryObjectsResult Query(RhinoOperationContext context, QueryObjectsParameters parameters)
        {
            ResolvedPredicates resolved = Resolve(context, parameters);

            // 必须走 AllObjects():`foreach doc.Objects` 会跳过隐藏对象与关闭图层上的对象,
            // 而本操作公布了 Visible/Locked 谓词,也承诺空谓词集等价于全量枚举 —— 看不见就都是空话。
            var matched = new List<QueriedObject>();
            foreach (RhinoObject item in context.AllObjects())
            {
                context.ThrowIfCancelled();
                QueriedObject described = Describe(
                    context, item, parameters.IncludeUserStrings == true, parameters.IncludeGeometrySummary == true);
                if (Matches(parameters, described, resolved, item))
                {
                    matched.Add(described);
                }
            }

            int offset = Math.Max(0, parameters.Page?.Offset ?? 0);
            int limit = parameters.Page?.Limit > 0 ? parameters.Page.Limit : CommonOperationDtos.DefaultPageSize;

            return new QueryObjectsResult
            {
                TotalCount = matched.Count,
                Truncated = offset + limit < matched.Count,
                Objects = matched.Skip(offset).Take(limit).ToArray(),
            };
        }

        /// <summary>
        /// 组之间按 <see cref="ObjectFilterMode"/> 组合,组内恒 OR。
        /// **空谓词集等价于全量枚举**,不报错 —— 否则调用方要为「有没有过滤器」写两套分支。
        /// </summary>
        static bool Matches(
            QueryObjectsParameters parameters, QueriedObject described,
            ResolvedPredicates resolved, RhinoObject item)
        {
            var verdicts = new List<bool>();
            if (resolved.Ids.Count > 0) verdicts.Add(resolved.Ids.Contains(described.Id));
            if (resolved.Names.Count > 0) verdicts.Add(resolved.Names.Contains(described.Name));
            if (resolved.Types.Count > 0) verdicts.Add(resolved.Types.Contains(described.ObjectType));
            if (resolved.Layers.Count > 0) verdicts.Add(resolved.Layers.Contains(item.Attributes.LayerIndex));
            if (resolved.Materials.Count > 0) verdicts.Add(resolved.Materials.Contains(described.MaterialId));
            if (parameters.Colors.Length > 0) verdicts.Add(parameters.Colors.Any(c => SameColor(c, described.Color)));
            if (parameters.UserStrings != null && parameters.UserStrings.Count > 0)
            {
                verdicts.Add(MatchesUserStrings(parameters.UserStrings, item.Attributes.ReadUserStrings()));
            }
            if (parameters.Visible != null) verdicts.Add(described.Visible == parameters.Visible.Value);
            if (parameters.Locked != null) verdicts.Add(described.Locked == parameters.Locked.Value);
            if (parameters.Selected != null) verdicts.Add(described.Selected == parameters.Selected.Value);
            if (parameters.InBlockDefinition != null)
            {
                verdicts.Add(described.InBlockDefinition == parameters.InBlockDefinition.Value);
            }
            if (parameters.IsBlockInstance != null)
            {
                verdicts.Add((described.BlockName.Length > 0) == parameters.IsBlockInstance.Value);
            }
            if (parameters.InGroup != null) verdicts.Add((described.GroupCount > 0) == parameters.InGroup.Value);

            if (verdicts.Count == 0) return true;
            return parameters.Mode == ObjectFilterMode.Any ? verdicts.Any(x => x) : verdicts.All(x => x);
        }

        /// <summary>键值**全部**匹配。仅判键是否存在的语义以后另加字段,不在同一个 map 里混两种。</summary>
        static bool MatchesUserStrings(
            Dictionary<string, string> required, Dictionary<string, string> actual) =>
            required.All(entry => actual.TryGetValue(entry.Key, out string value)
                && string.Equals(value, entry.Value, StringComparison.Ordinal));

        static bool SameColor(ColorRgba wanted, ColorRgba actual) =>
            wanted.R == actual.R && wanted.G == actual.G && wanted.B == actual.B && wanted.A == actual.A;

        /// <summary>材质按名字或 Guid 认。认不出来就抛 —— 同图层名一样,静默返回 0 条最难被发现。</summary>
        static HashSet<Guid> ResolveMaterials(RhinoOperationContext context, string[] wanted)
        {
            var resolved = new HashSet<Guid>();
            foreach (string entry in wanted)
            {
                Material match = Guid.TryParse(entry, out Guid id)
                    ? context.Document.Materials.FirstOrDefault(m => m.Id == id)
                    : context.Document.Materials.FirstOrDefault(
                        m => string.Equals(m.Name, entry, StringComparison.OrdinalIgnoreCase));
                if (match == null)
                {
                    throw new ArgumentException($"No material named or identified by '{entry}'.");
                }
                resolved.Add(match.Id);
            }
            return resolved;
        }

        internal static QueriedObject Describe(
            RhinoOperationContext context, RhinoObject item,
            bool includeUserStrings = false, bool includeGeometry = false)
        {
            BoundingBox box = item.Geometry?.GetBoundingBox(accurate: true) ?? BoundingBox.Empty;
            System.Drawing.Color color = item.Attributes.DrawColor(context.Document);
            Material material = item.GetMaterial(frontMaterial: true);

            return new QueriedObject
            {
                Id = item.Id,
                Name = item.Attributes.Name ?? "",
                ObjectType = item.ObjectType.ToString(),
                Layer = context.Document.Layers[item.Attributes.LayerIndex].FullPath,
                Selected = item.IsSelected(checkSubObjects: false) != 0,
                Visible = item.Visible,
                HiddenByLayer = item.Attributes.Visible && !context.Document.Layers[item.Attributes.LayerIndex].IsVisible,
                InBlockDefinition = item.IsInstanceDefinitionGeometry,
                BlockName = (item as InstanceObject)?.InstanceDefinition?.Name ?? "",
                GroupCount = item.GroupCount,
                Locked = item.IsLocked,
                Color = new ColorRgba { R = color.R, G = color.G, B = color.B, A = color.A },
                ColorSource = item.Attributes.ColorSource.ToString(),
                MaterialId = material?.Id ?? Guid.Empty,
                MaterialName = material?.Name ?? "",
                MaterialSource = item.Attributes.MaterialSource.ToString(),
                BoundingBoxMin = RhinoOperationSupport.FromPoint(box.Min),
                BoundingBoxMax = RhinoOperationSupport.FromPoint(box.Max),
                UserStrings = includeUserStrings
                    ? item.Attributes.ReadUserStrings()
                    : new Dictionary<string, string>(),
                GeometrySummary = includeGeometry
                    ? AnalysisSelectionLayerOperations.Summarize(item)
                    : null,
            };
        }
    }
}
