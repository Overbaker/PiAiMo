// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using AiMo.Common.Capture;
using Rhino.Display;
using Rhino;
using Rhino.DocObjects;
using Rhino.Geometry;
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// 对象 CRUD 与文档/对象查询(11 条)。参数与结果 DTO 就近嵌在这里 —— 全部已注册操作若各起一个文件,
    /// 读的人要在几十个几乎空白的文件之间跳,而它们本来就是同一组语义。
    /// </summary>
    sealed class DocumentObjectOperations : OperationGroup<RhinoOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.RhinoDocument;

        // —— 参数 / 结果 ——

        public sealed class NoParameters
        {
        }

        public sealed class DocumentSummaryResult
        {
            public string Name { get; set; } = "";
            public string Path { get; set; } = "";
            public int ObjectCount { get; set; }

            /// <summary>
            /// 其中**当前看得见**的有多少(对象未隐藏且图层打开)。
            /// 单给一个总数会让调用方以为 `get_objects` 回来的那一堆都是能看见的 ——
            /// 真实工程文件上这两个数可以差一个量级(OCT A4-405:15540 个里只有 2344 个可见)。
            /// </summary>
            public int VisibleObjectCount { get; set; }

            /// <summary>
            /// 其中属于**块定义**的有多少 —— 它们在对象表里,但不是摆在场景里的东西。
            /// 与 <see cref="VisibleObjectCount"/> 是两个正交的口径,别相加。
            /// </summary>
            public int BlockDefinitionObjectCount { get; set; }

            public int BlockDefinitionCount { get; set; }
            public int GroupCount { get; set; }
            /// <summary>保留字段:恒等于 <see cref="LayerInfos"/> 逐项的 FullPath。删它会破坏「就地扩 1.0.0」。</summary>
            public string[] Layers { get; set; } = Array.Empty<string>();

            /// <summary>
            /// 结构化图层。只回字符串路径的话,调用方看不出哪些层是关着的、锁着的、空的 ——
            /// 而在 306 层的真实工程文件上,那正是它最需要先知道的事。
            /// **不返回每层的样本对象**:那会把返回体撑爆,样本请走分页的 get_objects(layer=...)。
            /// </summary>
            public LayerInfo[] LayerInfos { get; set; } = Array.Empty<LayerInfo>();
            public string CurrentLayer { get; set; } = "";
            public string ModelUnits { get; set; } = "";
            public double AbsoluteTolerance { get; set; }
            public double AngleToleranceDegrees { get; set; }
        }

        public sealed class LayerInfo
        {
            public Guid Id { get; set; }
            public string Name { get; set; } = "";
            public string FullPath { get; set; } = "";
            public ColorRgba Color { get; set; } = new ColorRgba();

            /// <summary>已含祖先继承 —— 父层关掉时子层这里也是 false。</summary>
            public bool Visible { get; set; }

            public bool Locked { get; set; }

            /// <summary>
            /// **直接**挂在该层上的对象数,不递归子层。
            /// 递归会让父子两层的计数相加超过文档总数,调用方据此做不了任何守恒判断。
            /// 若日后确需递归,另加 DescendantObjectCount,不要重载这一个数。
            /// </summary>
            public int ObjectCount { get; set; }
        }

        public sealed class GetObjectsParameters
        {
            public PageRequest? Page { get; set; }

            /// <summary>只要这个图层(全路径)上的对象。空 = 不过滤。</summary>
            public string Layer { get; set; } = "";

            /// <summary>只要这个类型的对象(<see cref="ObjectType"/> 名)。空 = 不过滤。</summary>
            public string ObjectType { get; set; } = "";
        }

        public sealed class ObjectInfo
        {
            public Guid Id { get; set; }
            public string Name { get; set; } = "";
            public string ObjectType { get; set; } = "";
            public string Layer { get; set; } = "";
            public bool Selected { get; set; }

            /// <summary>
            /// **有效可见性**:对象自身没被隐藏**且**所在图层是打开的。
            /// 这是"我在视口里看得见它吗"的答案,也是列表里唯一值得默认展示的那个。
            /// </summary>
            public bool Visible { get; set; }

            /// <summary>
            /// 对象自身可见,但所在图层被关掉了 —— 解释它**为什么**看不见。
            /// <c>Layer.IsVisible</c> 已含祖先继承(真机实测:306 层、最深 6 级嵌套下,
            /// 「直接层开而祖先关」的对象为 0,且 <c>RhinoObject.Visible</c> 与整条链的判定完全一致),
            /// 所以这里读直接图层即可,不必自己走 ParentLayerId。
            /// </summary>
            public bool HiddenByLayer { get; set; }

            /// <summary>
            /// 它是**块定义里的几何**,不是摆在场景里的对象。
            ///
            /// 这类对象也在对象表里,但它们「看不见」的原因与隐藏、与图层都无关 —— 它们本来就不该被摆出来,
            /// 是块的内容。不区分的话,agent 会把它们当成「被隐藏的场景对象」去处理。
            /// 真机实测:OCT A4-405 有 266 个块定义、内含 **2257** 个对象。
            /// </summary>
            public bool InBlockDefinition { get; set; }

            /// <summary>本对象是块实例时,它引用的块定义名;否则空。</summary>
            public string BlockName { get; set; } = "";

            /// <summary>所属组的个数。0 = 不在任何组里。组不控制可见性,但它决定「选中一个等于选中哪些」。</summary>
            public int GroupCount { get; set; }

            public bool Locked { get; set; }

            public ScreenBox? ScreenBox { get; set; }

            public Point3 BoundingBoxMin { get; set; } = new Point3();
            public Point3 BoundingBoxMax { get; set; } = new Point3();
        }

        public sealed class GetSelectedObjectsParameters
        {
            public bool? IncludeScreenBoxes { get; set; }
            public string ViewName { get; set; } = "";
            /// <summary>把子对象选择(面/边/顶点)也读出来。默认关 —— 它要扫全表。Omitted = false.</summary>
            public bool? IncludeSubObjects { get; set; }

            /// <summary>把控制点选择也读出来。默认关。Omitted = false.</summary>
            public bool? IncludeGrips { get; set; }

            /// <summary>整对象选择里是否算上灯光。此前**硬编码为 false**,调用方无从改。Omitted = false.</summary>
            public bool? IncludeLights { get; set; }

            public PageRequest? Page { get; set; }
        }

        /// <summary>
        /// 选择状态。既有的 <see cref="Objects"/>/<see cref="TotalCount"/>/<see cref="Truncated"/>
        /// **含义与内容都不变**,新的两类各占一个数组 —— 三种选择在 Rhino 里就是分开的机制,
        /// 压成一个列表会逼调用方去猜每条是什么。
        /// </summary>
        public sealed class SelectedObjectsResult
        {
            public ObjectInfo[] Objects { get; set; } = Array.Empty<ObjectInfo>();
            public int TotalCount { get; set; }
            public bool Truncated { get; set; }

            public RhinoSelectionReader.SubObjectSelection[] SubObjects { get; set; } =
                Array.Empty<RhinoSelectionReader.SubObjectSelection>();

            public RhinoSelectionReader.GripSelection[] Grips { get; set; } =
                Array.Empty<RhinoSelectionReader.GripSelection>();
        }

        public sealed class ObjectListResult
        {
            public ObjectInfo[] Objects { get; set; } = Array.Empty<ObjectInfo>();
            public int TotalCount { get; set; }
            public bool Truncated { get; set; }
        }

        public enum PrimitiveKind
        {
            Point = 0,
            Line = 1,
            Circle = 2,
            Sphere = 3,
            Box = 4,
            Cylinder = 5,
            Polyline = 6,
        }

        /// <summary>
        /// 1.1.0 (host-integration 9.1): <see cref="Radius"/> and <see cref="Height"/> are optional, so a point needs
        /// only <see cref="Kind"/> and <see cref="Origin"/> (V2). They are conditionally required instead: the kinds
        /// that are defined by them have no host default and refuse their absence at binding.
        /// </summary>
        public sealed class CreateObjectParameters : IValidatableParameters
        {
            /// <summary>几何类型。封闭枚举:未知值在绑定期即被拒。</summary>
            public PrimitiveKind Kind { get; set; }

            public Point3? Origin { get; set; }

            /// <summary>Line 的终点;Polyline 的其余顶点。</summary>
            public Point3[] Points { get; set; } = Array.Empty<Point3>();

            /// <summary>Circle, Sphere and Cylinder only (required for them); ignored by the other kinds.</summary>
            public double? Radius { get; set; }

            /// <summary>Cylinder only (required for it); ignored by the other kinds.</summary>
            public double? Height { get; set; }

            public void Validate()
            {
                bool round = Kind == PrimitiveKind.Circle || Kind == PrimitiveKind.Sphere || Kind == PrimitiveKind.Cylinder;
                if (round && Radius == null)
                {
                    throw new ArgumentException($"'{Kind}' requires Radius.");
                }
                if (Kind == PrimitiveKind.Cylinder && Height == null)
                {
                    throw new ArgumentException("'Cylinder' requires Height.");
                }
            }

            /// <summary>Box 的三边长。</summary>
            public Point3? Size { get; set; }

            public ObjectAttributesPatch? Attributes { get; set; }
        }

        public sealed class CreateObjectResult
        {
            public Guid Id { get; set; }
        }

        public sealed class CreateObjectsParameters
        {
            public CreateObjectParameters[] Items { get; set; } = Array.Empty<CreateObjectParameters>();
        }

        public sealed class IdsResult
        {
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();
            public int Count { get; set; }
        }

        /// <summary>
        /// 1.1.0 (host-integration 9.1, edit rule): every field except <see cref="Id"/> is optional and an omitted
        /// field leaves that property unchanged, so a rename needs only Id + Attributes.Name (V2).
        /// </summary>
        public sealed class ModifyObjectParameters
        {
            public Guid Id { get; set; }
            public Point3? Translate { get; set; }
            public Point3? ScaleCenter { get; set; }

            /// <summary>Omitted = no scaling (as are values ≤ 0 and 1).</summary>
            public double? ScaleFactor { get; set; }

            /// <summary>绕 <see cref="RotationAxis"/> 转的角度(度)。Omitted = no rotation.</summary>
            public double? RotateDegrees { get; set; }
            public Point3? RotationCenter { get; set; }
            public Point3? RotationAxis { get; set; }
            public ObjectAttributesPatch? Attributes { get; set; }
        }

        public sealed class ModifyObjectsParameters
        {
            public ModifyObjectParameters[] Items { get; set; } = Array.Empty<ModifyObjectParameters>();
        }

        public sealed class ModifyResult
        {
            /// <summary>变换会换 id;只改属性则 id 不变。两种都如实回报。</summary>
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();
            public int Count { get; set; }
        }

        public sealed class DeleteObjectParameters
        {
            public Guid Id { get; set; }
        }

        public sealed class DeleteObjectResult
        {
            public bool Deleted { get; set; }
        }

        public sealed class ObjectIdParameters
        {
            public Guid Id { get; set; }
        }

        public sealed class GetObjectAttributesParameters
        {
            public Guid Id { get; set; }

            /// <summary>把几何摘要一并算出来。默认关 —— 面积/体积是真算,不该让每次读属性都付这个钱。Omitted = false.</summary>
            public bool? IncludeGeometrySummary { get; set; }
        }

        public sealed class ObjectAttributesResult
        {
            public Guid Id { get; set; }
            public string Name { get; set; } = "";
            public string Layer { get; set; } = "";
            public ColorRgba Color { get; set; } = new ColorRgba();
            public string ColorSource { get; set; } = "";

            /// <summary>
            /// **对象自身的**隐藏标志,不含图层状态 —— 这是既有字段,语义保持不变。
            /// 单看它会误判:OCT A4-405 的 15540 个对象这一项**全是 true**,而真正看得见的只有 2344 个。
            /// 要回答「看得见吗」请读 <see cref="EffectivelyVisible"/>。
            /// </summary>
            public bool Visible { get; set; }

            /// <summary>有效可见性:自身未隐藏**且**所在图层打开。</summary>
            public bool EffectivelyVisible { get; set; }

            /// <summary>自身可见但图层被关掉 —— 解释它为什么看不见。</summary>
            public bool HiddenByLayer { get; set; }

            public bool Locked { get; set; }

            /// <summary>解析后的材质标识。**不给材质表序号** —— 序号会随材质表增删整体位移。</summary>
            public Guid MaterialId { get; set; }

            public string MaterialName { get; set; } = "";

            /// <summary>材质从哪来:对象自己的,还是跟图层/父级的。</summary>
            public string MaterialSource { get; set; } = "";

            /// <summary>仅在请求时填充。与 <c>analyze_objects</c> 同一处实现。</summary>
            public AnalysisSelectionLayerOperations.ObjectMetrics? GeometrySummary { get; set; }

            /// <summary>保留字段:与 <see cref="UserStrings"/> 的键集恒等。删它会破坏「就地扩 1.0.0」的前提。</summary>
            public string[] UserStringKeys { get; set; } = Array.Empty<string>();

            /// <summary>UserString 的**键与值**。只回键的话,agent 读不出自己写进去的领域元数据。</summary>
            public Dictionary<string, string> UserStrings { get; set; } =
                new Dictionary<string, string>();
        }

        public sealed class UpdateObjectAttributesParameters
        {
            public Guid Id { get; set; }
            public ObjectAttributesPatch Patch { get; set; } = new ObjectAttributesPatch();
        }

        public sealed class UpdateObjectAttributesResult
        {
            public bool Updated { get; set; }
        }

        // —— 注册 ——

        protected override void Register()
        {
            Add<NoParameters, DocumentSummaryResult>(
                "get_document_summary", "1.0.0", OperationMutability.ReadOnly,
                (context, _) => Summarize(context));

            Add<GetObjectsParameters, ObjectListResult>(
                "get_objects", "1.0.0", OperationMutability.ReadOnly,
                (context, parameters) => List(context, Filter(context, parameters), parameters.Page));

            Add<GetSelectedObjectsParameters, SelectedObjectsResult>(
                "get_selected_objects_info", "1.2.0", OperationMutability.ReadOnly, DescribeSelection);

            Add<ObjectIdParameters, ObjectInfo>(
                "get_object_info", "1.0.0", OperationMutability.ReadOnly,
                (context, parameters) => Describe(context.Require(parameters.Id)));

            Add<GetObjectAttributesParameters, ObjectAttributesResult>(
                "get_object_attributes", "1.1.0", OperationMutability.ReadOnly,
                (context, parameters) => DescribeAttributes(
                    context, context.Require(parameters.Id), parameters.IncludeGeometrySummary == true));

            Add<CreateObjectParameters, CreateObjectResult>(
                "create_object", "1.1.0", OperationMutability.Mutating,
                (context, parameters) => new CreateObjectResult { Id = Create(context, parameters) });

            Add<CreateObjectsParameters, IdsResult>(
                "create_objects", "1.1.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    Guid[] ids = RhinoOperationSupport.RequireBatch(parameters.Items, "items")
                        .Select(item => { context.ThrowIfCancelled(); return Create(context, item); })
                        .ToArray();
                    return new IdsResult { Ids = ids, Count = ids.Length };
                });

            Add<ModifyObjectParameters, ModifyResult>(
                "modify_object", "1.1.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    Guid id = Modify(context, parameters);
                    return new ModifyResult { Ids = new[] { id }, Count = 1 };
                });

            Add<ModifyObjectsParameters, ModifyResult>(
                "modify_objects", "1.1.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    // 先整批校验再动手(design §9.6 的批量语义):一条 id 打错就不该留下半批改动。
                    IReadOnlyList<ModifyObjectParameters> items =
                        RhinoOperationSupport.RequireBatch(parameters.Items, "items");
                    foreach (ModifyObjectParameters item in items) context.Require(item.Id);

                    Guid[] ids = items
                        .Select(item => { context.ThrowIfCancelled(); return Modify(context, item); })
                        .ToArray();
                    return new ModifyResult { Ids = ids, Count = ids.Length };
                });

            Add<DeleteObjectParameters, DeleteObjectResult>(
                "delete_object", "1.0.0", OperationMutability.Mutating,
                (context, parameters) => new DeleteObjectResult
                {
                    Deleted = context.Document.Objects.Delete(parameters.Id, quiet: true),
                });

            Add<SetObjectUserStringsParameters, SetObjectUserStringsResult>(
                "set_object_user_strings", "1.0.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    parameters.Validate();
                    // Resolve every id and prepare every duplicate before the first document write.
                    var objects = parameters.Items.Select(edit => context.Require(edit.Id)).ToArray();
                    var originals = objects.Select(item => item.Attributes.Duplicate()).ToArray();
                    var attributes = originals.Select(item => item.Duplicate()).ToArray();
                    var conflicts = parameters.Items.Where((edit, i) => !edit.MatchesPrevious(key => originals[i].GetUserString(key), originals[i].ReadUserStrings().Keys)).Select(edit => edit.Id).ToArray();
                    if (conflicts.Length > 0)
                        throw new OperationRefusalException("tag_objects_conflict", "对象标签已更改 / Object tags changed: " + string.Join(", ", conflicts));
                    var previous = new ObjectUserStringsPrevious[objects.Length];
                    for (int i = 0; i < objects.Length; i++)
                    {
                        var edit = parameters.Items[i];
                        previous[i] = new ObjectUserStringsPrevious { ObjectId = edit.Id,
                            Values = edit.Set.Keys.Concat(edit.Delete).ToDictionary(key => key,
                                key => objects[i].Attributes.GetUserString(key)) };
                        foreach (var pair in edit.Set) attributes[i].SetUserString(pair.Key, pair.Value);
                        foreach (string key in edit.Delete) attributes[i].SetUserString(key, null);
                    }
                    // Restore in-handler while the dedicated undo scope is still active. Do not
                    // observe cancellation during compensation: every attempted object must be restored.
                    int attempted = -1;
                    try
                    {
                        for (int i = 0; i < objects.Length; i++)
                        {
                            context.ThrowIfCancelled();
                            attempted = i;
                            if (!context.Document.Objects.ModifyAttributes(objects[i], attributes[i], quiet: true))
                                throw new InvalidOperationException("The host could not write every object's tags.");
                        }
                        context.ThrowIfCancelled();
                    }
                    catch (Exception failure)
                    {
                        var failedRestores = new List<Guid>();
                        for (int i = attempted; i >= 0; i--)
                        {
                            try
                            {
                                if (!context.Document.Objects.ModifyAttributes(objects[i], originals[i], quiet: true))
                                    failedRestores.Add(objects[i].Id);
                            }
                            catch { failedRestores.Add(objects[i].Id); }
                        }
                        if (failedRestores.Count > 0)
                            throw new OperationRefusalException("tag_objects_rollback_failed", "Could not restore tags for: " + string.Join(", ", failedRestores) + "; " + failure.Message);
                        throw;
                    }
                    return new SetObjectUserStringsResult { Written = objects.Length, Previous = previous };
                });

            Add<UpdateObjectAttributesParameters, UpdateObjectAttributesResult>(
                "update_object_attributes", "1.0.0", OperationMutability.Mutating,
                (context, parameters) =>
                {
                    RhinoObject item = context.Require(parameters.Id);
                    ObjectAttributes attributes = item.Attributes.Duplicate();
                    if (!parameters.Patch.Apply(context, attributes))
                    {
                        return new UpdateObjectAttributesResult { Updated = false };
                    }
                    return new UpdateObjectAttributesResult
                    {
                        Updated = context.Document.Objects.ModifyAttributes(item, attributes, quiet: true),
                    };
                });
        }

        // —— 实现 ——

        internal static DocumentSummaryResult Summarize(RhinoOperationContext context) => new DocumentSummaryResult
        {
            Name = context.Document.Name ?? "",
            Path = context.Document.Path ?? "",
            // `Objects.Count` 就是对象总数,与 `AllObjects()`(走 ICollection.CopyTo)一致。
            // ⚠ 别改成 `foreach doc.Objects` 或先 `.Where()` —— 那条路会跳过隐藏对象与关闭图层上的对象,
            // 详见 `RhinoOperationSupport.AllObjects` 的注释与实测数字。
            ObjectCount = context.Document.Objects.Count,
            VisibleObjectCount = context.AllObjects().Count(x => x.Visible),
            BlockDefinitionObjectCount = context.AllObjects().Count(x => x.IsInstanceDefinitionGeometry),
            BlockDefinitionCount = context.Document.InstanceDefinitions.Count,
            GroupCount = context.Document.Groups.Count,
            Layers = context.Document.Layers.Select(l => l.FullPath).OrderBy(x => x, StringComparer.Ordinal).ToArray(),
            LayerInfos = DescribeLayers(context),
            CurrentLayer = context.Document.Layers.CurrentLayer.FullPath,
            ModelUnits = context.Document.ModelUnitSystem.ToString(),
            AbsoluteTolerance = context.Document.ModelAbsoluteTolerance,
            AngleToleranceDegrees = context.Document.ModelAngleToleranceDegrees,
        };

        /// <summary>
        /// 每层的对象数用**一次遍历按 LayerIndex 聚合**得出。
        /// 按层去反复扫对象表是 O(层数 × 对象数) —— 306 层 × 15540 个对象就是四百多万次比较,
        /// 而这条算子是 agent 认识一份文档的第一步。
        /// </summary>
        static LayerInfo[] DescribeLayers(RhinoOperationContext context)
        {
            var counts = new Dictionary<int, int>();
            foreach (RhinoObject item in context.AllObjects())
            {
                int index = item.Attributes.LayerIndex;
                counts[index] = counts.TryGetValue(index, out int n) ? n + 1 : 1;
            }

            return context.Document.Layers
                .Select(layer => new LayerInfo
                {
                    Id = layer.Id,
                    Name = layer.Name ?? "",
                    FullPath = layer.FullPath,
                    Color = new ColorRgba
                    {
                        R = layer.Color.R, G = layer.Color.G, B = layer.Color.B, A = layer.Color.A,
                    },
                    Visible = layer.IsVisible,
                    Locked = layer.IsLocked,
                    ObjectCount = counts.TryGetValue(layer.Index, out int n) ? n : 0,
                })
                .OrderBy(x => x.FullPath, StringComparer.Ordinal)
                .ToArray();
        }

        static IEnumerable<RhinoObject> Filter(RhinoOperationContext context, GetObjectsParameters parameters)
        {
            // 起点必须是 AllObjects()。此前是 `context.Document.Objects`,于是**同一个算子的覆盖面
            // 取决于调用方传没传过滤条件**:不传时 `ToList()` 走 LINQ 的 ICollection 快路径拿到全表,
            // 一传就退回 GetEnumerator() 而它会跳过隐藏对象与关闭图层上的对象。
            // OCT A4-405 上实测:不带过滤 15540,按 306 层逐层求和只剩 1367 —— 少看 11 倍且不报截断。
            IEnumerable<RhinoObject> items = context.AllObjects();
            if (!string.IsNullOrEmpty(parameters.Layer))
            {
                int layer = context.RequireLayerIndex(parameters.Layer);
                items = items.Where(x => x.Attributes.LayerIndex == layer);
            }
            if (!string.IsNullOrEmpty(parameters.ObjectType))
            {
                items = items.Where(x =>
                    string.Equals(x.ObjectType.ToString(), parameters.ObjectType, StringComparison.OrdinalIgnoreCase));
            }
            return items;
        }

        /// <summary>
        /// 三个 include 全关时,结果与本 change 之前**逐字段可投影**:
        /// <c>Objects</c>/<c>TotalCount</c>/<c>Truncated</c> 与旧行为一致,另两个数组为空。
        /// 这条不是客套 —— 它是老调用方不被这次扩展弄坏的唯一保证。
        /// </summary>
        static SelectedObjectsResult DescribeSelection(
            RhinoOperationContext context, GetSelectedObjectsParameters parameters)
        {
            ObjectListResult objects = List(
                context,
                RhinoSelectionReader.SelectedObjects(context, parameters.IncludeLights == true, includeGrips: false),
                parameters.Page);

            if (parameters.IncludeScreenBoxes == true)
            {
                RhinoView view = string.IsNullOrEmpty(parameters.ViewName) ? context.Document.Views.ActiveView
                    : context.Document.Views.Find(parameters.ViewName, compareCase: false);
                if (view == null) throw new ArgumentException("No matching viewport.");
                if (view is RhinoPageView) throw new InvalidOperationException("view_capture_page_viewport");
                foreach (ObjectInfo info in objects.Objects)
                {
                    BoundingBox bounds = context.Require(info.Id).Geometry?.GetBoundingBox(true) ?? BoundingBox.Empty;
                    if (!bounds.IsValid) continue;
                    info.ScreenBox = ScreenBoxes.Clip(bounds.GetCorners().Select(point => {
                        var pixel = view.ActiveViewport.WorldToClient(point);
                        return new ScreenPoint(pixel.X, pixel.Y);
                    }), view.ActiveViewport.Size.Width, view.ActiveViewport.Size.Height);
                }
            }
            return new SelectedObjectsResult
            {
                Objects = objects.Objects,
                TotalCount = objects.TotalCount,
                Truncated = objects.Truncated,
                SubObjects = parameters.IncludeSubObjects == true
                    ? RhinoSelectionReader.SelectedSubObjects(context).ToArray()
                    : Array.Empty<RhinoSelectionReader.SubObjectSelection>(),
                Grips = parameters.IncludeGrips == true
                    ? RhinoSelectionReader.SelectedGrips(context).ToArray()
                    : Array.Empty<RhinoSelectionReader.GripSelection>(),
            };
        }

        static ObjectListResult List(
            RhinoOperationContext context, IEnumerable<RhinoObject> items, PageRequest? page)
        {
            List<RhinoObject> all = items.ToList();
            int offset = Math.Max(0, page?.Offset ?? 0);
            int limit = page?.Limit > 0 ? page.Limit : CommonOperationDtos.DefaultPageSize;

            return new ObjectListResult
            {
                TotalCount = all.Count,
                Truncated = offset + limit < all.Count,
                Objects = all.Skip(offset).Take(limit).Select(Describe).ToArray(),
            };
        }

        static ObjectInfo Describe(RhinoObject item)
        {
            BoundingBox box = item.Geometry?.GetBoundingBox(accurate: true) ?? BoundingBox.Empty;
            Layer layer = item.Document.Layers[item.Attributes.LayerIndex];
            return new ObjectInfo
            {
                Id = item.Id,
                Name = item.Attributes.Name ?? "",
                ObjectType = item.ObjectType.ToString(),
                Layer = layer.FullPath,
                Selected = item.IsSelected(checkSubObjects: false) != 0,
                // `RhinoObject.Visible` 已经把图层状态算进去了;`Attributes.Visible` 只是对象自己的标志。
                // 真实工程文件上两者差得很远:OCT A4-405 的 15540 个对象里,
                // `Attributes.Visible` 全为 true,而真正看得见的只有 2344 个 —— 差的 13196 个全是图层被关掉。
                Visible = item.Visible,
                HiddenByLayer = item.Attributes.Visible && !layer.IsVisible,
                InBlockDefinition = item.IsInstanceDefinitionGeometry,
                BlockName = (item as InstanceObject)?.InstanceDefinition?.Name ?? "",
                GroupCount = item.GroupCount,
                Locked = item.IsLocked,
                BoundingBoxMin = RhinoOperationSupport.FromPoint(box.Min),
                BoundingBoxMax = RhinoOperationSupport.FromPoint(box.Max),
            };
        }

        static ObjectAttributesResult DescribeAttributes(
            RhinoOperationContext context, RhinoObject item, bool includeGeometrySummary)
        {
            System.Drawing.Color color = item.Attributes.DrawColor(context.Document);
            Dictionary<string, string> userStrings = item.Attributes.ReadUserStrings();
            Material material = item.GetMaterial(frontMaterial: true);
            return new ObjectAttributesResult
            {
                UserStrings = userStrings,
                Id = item.Id,
                Name = item.Attributes.Name ?? "",
                Layer = context.Document.Layers[item.Attributes.LayerIndex].FullPath,
                Color = new ColorRgba { R = color.R, G = color.G, B = color.B, A = color.A },
                ColorSource = item.Attributes.ColorSource.ToString(),
                Visible = item.Attributes.Visible,
                EffectivelyVisible = item.Visible,
                HiddenByLayer = item.Attributes.Visible
                    && !context.Document.Layers[item.Attributes.LayerIndex].IsVisible,
                Locked = item.IsLocked,
                MaterialId = material?.Id ?? Guid.Empty,
                MaterialName = material?.Name ?? "",
                MaterialSource = item.Attributes.MaterialSource.ToString(),
                GeometrySummary = includeGeometrySummary
                    ? AnalysisSelectionLayerOperations.Summarize(item)
                    : null,
                // 恒等于 UserStrings 的键集 —— 两处各算一份就会漂移。
                UserStringKeys = userStrings.Keys.OrderBy(x => x, StringComparer.Ordinal).ToArray(),
            };
        }

        static Guid Create(RhinoOperationContext context, CreateObjectParameters parameters)
        {
            Point3d origin = parameters.Origin.ToPoint();
            var attributes = new ObjectAttributes();
            parameters.Attributes?.Apply(context, attributes);

            switch (parameters.Kind)
            {
                case PrimitiveKind.Point:
                    return context.Document.Objects.AddPoint(origin, attributes);

                case PrimitiveKind.Line:
                    return context.Document.Objects.AddLine(
                        new Line(origin, RequirePoints(parameters, 1)[0]), attributes);

                case PrimitiveKind.Polyline:
                    var vertices = new List<Point3d> { origin };
                    vertices.AddRange(RequirePoints(parameters, 2).Select(p => p));
                    return context.Document.Objects.AddPolyline(vertices, attributes);

                // Presence of Radius/Height is checked at binding (CreateObjectParameters.Validate).
                case PrimitiveKind.Circle:
                    RhinoOperationSupport.RequirePositive(parameters.Radius.GetValueOrDefault(), "radius");
                    return context.Document.Objects.AddCircle(
                        new Circle(origin, parameters.Radius.GetValueOrDefault()), attributes);

                case PrimitiveKind.Sphere:
                    RhinoOperationSupport.RequirePositive(parameters.Radius.GetValueOrDefault(), "radius");
                    return context.Document.Objects.AddSphere(
                        new Sphere(origin, parameters.Radius.GetValueOrDefault()), attributes);

                case PrimitiveKind.Cylinder:
                    RhinoOperationSupport.RequirePositive(parameters.Radius.GetValueOrDefault(), "radius");
                    RhinoOperationSupport.RequirePositive(parameters.Height.GetValueOrDefault(), "height");
                    var circle = new Circle(new Plane(origin, Vector3d.ZAxis), parameters.Radius.GetValueOrDefault());
                    return context.Document.Objects.AddBrep(
                        new Cylinder(circle, parameters.Height.GetValueOrDefault()).ToBrep(capBottom: true, capTop: true),
                        attributes);

                case PrimitiveKind.Box:
                    if (parameters.Size == null)
                    {
                        throw new ArgumentException("'size' is required for a box.");
                    }
                    RhinoOperationSupport.RequirePositive(parameters.Size.X, "size.x");
                    RhinoOperationSupport.RequirePositive(parameters.Size.Y, "size.y");
                    RhinoOperationSupport.RequirePositive(parameters.Size.Z, "size.z");
                    var box = new Box(
                        new Plane(origin, Vector3d.ZAxis),
                        new Interval(0, parameters.Size.X),
                        new Interval(0, parameters.Size.Y),
                        new Interval(0, parameters.Size.Z));
                    return context.Document.Objects.AddBrep(box.ToBrep(), attributes);

                default:
                    throw new ArgumentOutOfRangeException(nameof(parameters.Kind));
            }
        }

        static Point3d[] RequirePoints(CreateObjectParameters parameters, int minimum)
        {
            if (parameters.Points.Length < minimum)
            {
                throw new ArgumentException($"'{parameters.Kind}' requires at least {minimum} more point(s).");
            }
            return parameters.Points.Select(p => p.ToPoint()).ToArray();
        }

        /// <summary>
        /// 变换与属性一次做完。变换会换 id(Rhino 的 <c>Transform</c> 语义),所以回报的是**变换后**的 id;
        /// 只改属性时 id 不变。调用方据此决定后续引用哪个。
        /// </summary>
        static Guid Modify(RhinoOperationContext context, ModifyObjectParameters parameters)
        {
            RhinoObject item = context.Require(parameters.Id);
            Transform transform = BuildTransform(parameters);

            Guid id = parameters.Id;
            if (transform != Transform.Identity)
            {
                id = context.Document.Objects.Transform(item, transform, deleteOriginal: true);
                if (id == Guid.Empty)
                {
                    throw new InvalidOperationException($"Transform of {parameters.Id} failed.");
                }
                item = context.Require(id);
            }

            if (parameters.Attributes != null)
            {
                ObjectAttributes attributes = item.Attributes.Duplicate();
                if (parameters.Attributes.Apply(context, attributes))
                {
                    context.Document.Objects.ModifyAttributes(item, attributes, quiet: true);
                }
            }
            return id;
        }

        static Transform BuildTransform(ModifyObjectParameters parameters)
        {
            Transform transform = Transform.Identity;
            if (parameters.Translate != null)
            {
                transform = Transform.Translation(parameters.Translate.ToVector()) * transform;
            }
            // Omitted scale / rotation leave the object unchanged (edit rule, host-integration 9.1).
            double scale = parameters.ScaleFactor ?? 1.0;
            double degrees = parameters.RotateDegrees ?? 0.0;
            if (scale > 0 && Math.Abs(scale - 1.0) > RhinoMath.ZeroTolerance)
            {
                transform = Transform.Scale(parameters.ScaleCenter.ToPoint(), scale) * transform;
            }
            if (Math.Abs(degrees) > RhinoMath.ZeroTolerance)
            {
                Vector3d axis = parameters.RotationAxis == null ? Vector3d.ZAxis : parameters.RotationAxis.ToVector();
                if (axis.IsZero)
                {
                    throw new ArgumentException("'rotationAxis' must not be a zero vector.");
                }
                transform = Transform.Rotation(
                    RhinoMath.ToRadians(degrees), axis, parameters.RotationCenter.ToPoint()) * transform;
            }
            return transform;
        }
    }
}
