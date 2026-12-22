// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Rhino;
using Rhino.DocObjects;
using Rhino.Geometry;
using Rhino.Geometry.Intersect;
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Rhino.Operations
{
    /// <summary>分析、选择与图层(8 条)。</summary>
    sealed class AnalysisSelectionLayerOperations : OperationGroup<RhinoOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.RhinoDocument;

        // —— 参数 / 结果 ——

        public sealed class IdsParameters
        {
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();
        }

        public sealed class ObjectMetrics
        {
            public Guid Id { get; set; }
            public string ObjectType { get; set; } = "";
            public Point3 BoundingBoxMin { get; set; } = new Point3();
            public Point3 BoundingBoxMax { get; set; } = new Point3();
            public Point3? Centroid { get; set; }

            /// <summary>不适用的度量给 null,而不是 0 —— 0 是个合法的面积。</summary>
            public double? Length { get; set; }
            public double? Area { get; set; }
            public double? Volume { get; set; }
            public bool? IsClosed { get; set; }
        }

        public sealed class MetricsResult
        {
            public ObjectMetrics[] Objects { get; set; } = Array.Empty<ObjectMetrics>();
            public Point3 BoundingBoxMin { get; set; } = new Point3();
            public Point3 BoundingBoxMax { get; set; } = new Point3();
            public double TotalLength { get; set; }
            public double TotalArea { get; set; }
            public double TotalVolume { get; set; }
        }

        public sealed class MeasureParameters
        {
            /// <summary>两点距离。给了就只算距离,忽略 <see cref="Ids"/>。</summary>
            public Point3? From { get; set; }
            public Point3? To { get; set; }
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();
        }

        public sealed class MeasureResult
        {
            public double? Distance { get; set; }
            public double TotalLength { get; set; }
            public double TotalArea { get; set; }
            public double TotalVolume { get; set; }
        }

        public sealed class SectionProfileParameters
        {
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();
            public Point3 PlaneOrigin { get; set; } = new Point3();
            public Point3 PlaneNormal { get; set; } = new Point3 { Z = 1 };

            /// <summary>true = 把截面曲线加进文档;false = 只回报数量与长度。Omitted = false.</summary>
            public bool? Bake { get; set; }
            public ToleranceOverride? Tolerance { get; set; }
        }

        public sealed class SectionProfileResult
        {
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();
            public int CurveCount { get; set; }
            public double TotalLength { get; set; }
        }

        public sealed class SelectObjectsParameters
        {
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();

            /// <summary>先清空既有选择。默认 true —— 「选中这些」通常意味着「只选中这些」。Omitted = true.</summary>
            public bool? Replace { get; set; }

            /// <summary>true = 取消选择这些 id。Omitted = false.</summary>
            public bool? Deselect { get; set; }
        }

        public sealed class SelectObjectsResult
        {
            public int SelectedCount { get; set; }
        }

        /// <summary>
        /// 与 <c>query_objects</c> 同一套谓词,但用来**选择**。
        ///
        /// 存在的理由:没有它,「选中所有屋顶」必须先查一次拿回一串 id、再送回来选一次 ——
        /// 调用方被迫写胶水搬运 GUID,而那段胶水是 2026-08-20 那次失败的直接死因。
        ///
        /// 字段是 <see cref="ObjectQueryOperations.QueryObjectsParameters"/> 谓词部分的镜像。
        /// 不复用那个类型,是因为它带着 <c>Page</c> 与两个 <c>Include*</c> —— 分页对选择是有害的
        /// (见 <see cref="ObjectQueryOperations.MatchAll"/>),而 <c>Include*</c> 只影响返回体。
        /// 镜像会漂移,所以有一条源码守卫按属性逐条对账,少一个就判红。
        /// </summary>
        public sealed class SelectByQueryParameters
        {
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();
            public string[] Names { get; set; } = Array.Empty<string>();
            public string[] ObjectTypes { get; set; } = Array.Empty<string>();
            public string[] Layers { get; set; } = Array.Empty<string>();
            public ColorRgba[] Colors { get; set; } = Array.Empty<ColorRgba>();
            public string[] Materials { get; set; } = Array.Empty<string>();
            public Dictionary<string, string>? UserStrings { get; set; }
            public bool? Visible { get; set; }
            public bool? Locked { get; set; }
            public bool? Selected { get; set; }
            public bool? InBlockDefinition { get; set; }
            public bool? IsBlockInstance { get; set; }
            public bool? InGroup { get; set; }
            /// <summary>Omitted = All (as in <c>query_objects</c>).</summary>
            public ObjectQueryOperations.ObjectFilterMode? Mode { get; set; }

            /// <summary>先清空既有选择。默认 true —— 「选中这些」通常意味着「只选中这些」。Omitted = true.</summary>
            public bool? Replace { get; set; }

            /// <summary>true = 取消选择匹配到的对象。Omitted = false.</summary>
            public bool? Deselect { get; set; }

            internal ObjectQueryOperations.QueryObjectsParameters ToQuery() =>
                new ObjectQueryOperations.QueryObjectsParameters
                {
                    Ids = Ids,
                    Names = Names,
                    ObjectTypes = ObjectTypes,
                    Layers = Layers,
                    Colors = Colors,
                    Materials = Materials,
                    UserStrings = UserStrings,
                    Visible = Visible,
                    Locked = Locked,
                    Selected = Selected,
                    InBlockDefinition = InBlockDefinition,
                    IsBlockInstance = IsBlockInstance,
                    InGroup = InGroup,
                    Mode = Mode,
                };
        }

        public sealed class SelectByQueryResult
        {
            /// <summary>谓词命中的对象数。</summary>
            public int MatchedCount { get; set; }

            /// <summary>与 <c>select_objects</c> 同一口径:**全文档当前选中总数**,不是本次选中数。</summary>
            public int SelectedCount { get; set; }

            /// <summary>
            /// 命中了却没能选上的对象(锁定、隐藏、图层关闭…)。
            ///
            /// 单列出来,是因为只回一个数字时调用方分不清「图层里本来就少」与「有几个没选上」——
            /// 两者要采取的动作完全不同。
            /// </summary>
            public Guid[] UnselectableIds { get; set; } = Array.Empty<Guid>();

            /// <summary>id 列表按 <see cref="UnselectableIdCap"/> 截断时为 true;计数不受截断影响。</summary>
            public bool UnselectableIdsTruncated { get; set; }
        }

        public sealed class CreateLayerParameters
        {
            /// <summary>图层全路径,用 <c>::</c> 分隔父子(Rhino 约定)。缺失的父层会一并建出。</summary>
            public string FullPath { get; set; } = "";
            public ColorRgba? Color { get; set; }

            /// <summary>Visibility of the new leaf layer. Omitted = visible (the host default).</summary>
            public bool? Visible { get; set; }
        }

        public sealed class LayerResult
        {
            public string FullPath { get; set; } = "";
            public int Index { get; set; }
            public Guid Id { get; set; }
        }

        public sealed class DeleteLayerParameters
        {
            public string FullPath { get; set; } = "";
        }

        public sealed class DeleteLayerResult
        {
            public bool Deleted { get; set; }
        }

        public sealed class CurrentLayerParameters
        {
            /// <summary>空 = 只读当前图层;非空 = 设为当前。</summary>
            public string FullPath { get; set; } = "";
        }

        /// <summary>坐标系。Z 轴由 X×Y 导出 —— 只传两根轴,少一处自相矛盾的可能。</summary>
        public sealed class Frame3
        {
            public Point3 Origin { get; set; } = new Point3();
            public Point3 XAxis { get; set; } = new Point3();
            public Point3 YAxis { get; set; } = new Point3();
        }

        public enum OrientedBoundingBoxMode
        {
            World = 0,
            Pca = 1,
            Custom = 2,
        }

        public sealed class GetOrientedBoundingBoxParameters : IValidatableParameters
        {
            public Guid[] Ids { get; set; } = Array.Empty<Guid>();
            /// <summary>Omitted = <see cref="OrientedBoundingBoxMode.World"/>.</summary>
            public OrientedBoundingBoxMode? Mode { get; set; }
            public Frame3? CustomFrame { get; set; }

            /// <summary>
            /// 把算出的坐标系写进对象 UserString。**默认 false** ——
            /// 一次查询不该在用户文档里留下东西。Omitted = false.
            /// </summary>
            public bool? PersistFrame { get; set; }

            public void Validate()
            {
                if (Mode == OrientedBoundingBoxMode.Custom && CustomFrame == null)
                {
                    throw new ArgumentException("'CustomFrame' is required when Mode is Custom.");
                }
                if (Ids.Length == 0)
                {
                    throw new ArgumentException("'Ids' must not be empty.");
                }
            }
        }

        public sealed class OrientedBoundingBoxResult
        {
            /// <summary>**实际**采用的模式。PCA 退化时这里是 World,而不是调用方请求的那个。</summary>
            public string AppliedMode { get; set; } = "";

            public Frame3 Frame { get; set; } = new Frame3();

            /// <summary>盒子在自有坐标系下的三边长。</summary>
            public Point3 Size { get; set; } = new Point3();

            /// <summary>八个角点(世界坐标),让调用方不必自己从 frame 重建。</summary>
            public Point3[] Corners { get; set; } = Array.Empty<Point3>();

            public double Volume { get; set; }

            /// <summary>PCA 相对世界轴盒的体积比。1 = 没有任何改善。</summary>
            public double VolumeRatio { get; set; }

            /// <summary>坐标系被写进了哪些对象。<c>PersistFrame=false</c> 时为空。</summary>
            public Guid[] PersistedTo { get; set; } = Array.Empty<Guid>();
        }

        /// <summary>持久化用的保留键前缀 —— 不占用用户自定义键名空间。</summary>
        const string ObbKeyPrefix = "aimo.obb.";

        // —— 注册 ——

        protected override void Register()
        {
            Add<IdsParameters, MetricsResult>(
                "analyze_objects", "1.0.0", OperationMutability.ReadOnly,
                (context, parameters) => Analyze(context, Resolve(context, parameters.Ids)));

            Add<MeasureParameters, MeasureResult>(
                "measure_objects", "1.0.0", OperationMutability.ReadOnly,
                (context, parameters) =>
                {
                    if (parameters.From != null && parameters.To != null)
                    {
                        return new MeasureResult
                        {
                            Distance = parameters.From.ToPoint().DistanceTo(parameters.To.ToPoint()),
                        };
                    }
                    MetricsResult metrics = Analyze(context, Resolve(context, parameters.Ids));
                    return new MeasureResult
                    {
                        TotalLength = metrics.TotalLength,
                        TotalArea = metrics.TotalArea,
                        TotalVolume = metrics.TotalVolume,
                    };
                });

            // 与 section_profile 同一条理由:`PersistFrame` 会改文档,而注册期决定不了运行期走哪支,
            // 故一律按 mutating 注册。注册成只读会让写入路径绕过 undo 与乐观并发。
            Add<GetOrientedBoundingBoxParameters, OrientedBoundingBoxResult>(
                "get_oriented_bounding_box", "1.1.0", OperationMutability.Mutating, OrientedBox);

            // 只在 Bake 时才改文档 —— 但注册期决定不了运行期的分支,故一律按 mutating 注册。
            // 宁可让只读调用多带一个世代,也不要让一条会改文档的操作绕过 undo 与 EffectSet。
            Add<SectionProfileParameters, SectionProfileResult>(
                "section_profile", "1.1.0", OperationMutability.Mutating,
                Section);

            Add<SelectObjectsParameters, SelectObjectsResult>(
                "select_objects", "1.1.0", OperationMutability.ReadOnly,
                (context, parameters) =>
                {
                    // 选择状态不进 undo、也不产生 created/deleted —— 它不是文档内容的变更。
                    bool replace = parameters.Replace ?? true;
                    bool deselect = parameters.Deselect ?? false;
                    if (replace && !deselect)
                    {
                        context.Document.Objects.UnselectAll();
                    }
                    foreach (RhinoObject item in Resolve(context, parameters.Ids))
                    {
                        context.ThrowIfCancelled();
                        item.Select(!deselect);
                    }
                    context.Document.Views.Redraw();
                    return new SelectObjectsResult
                    {
                        SelectedCount = context.Document.Objects
                            .GetSelectedObjects(includeLights: false, includeGrips: false).Count(),
                    };
                });

            // 只读:选择状态不是文档内容,不进 undo、不产生 created/deleted,因而不要世代。
            Add<SelectByQueryParameters, SelectByQueryResult>(
                "select_by_query", "1.1.0", OperationMutability.ReadOnly,
                SelectByQuery);

            Add<CreateLayerParameters, LayerResult>(
                "create_layer", "1.1.0", OperationMutability.Mutating,
                CreateLayer);

            Add<DeleteLayerParameters, DeleteLayerResult>(
                "delete_layer", "1.0.0", OperationMutability.Mutating,
                (context, parameters) => new DeleteLayerResult
                {
                    Deleted = context.Document.Layers.Delete(
                        context.RequireLayerIndex(parameters.FullPath), quiet: true),
                });

            Add<CurrentLayerParameters, LayerResult>(
                "get_or_set_current_layer", "1.0.0", OperationMutability.ReadOnly,
                (context, parameters) =>
                {
                    if (!string.IsNullOrEmpty(parameters.FullPath))
                    {
                        context.Document.Layers.SetCurrentLayerIndex(
                            context.RequireLayerIndex(parameters.FullPath), quiet: true);
                    }
                    return Describe(context.Document.Layers.CurrentLayer);
                });
        }

        // —— 实现 ——

        /// <summary>回报的未选中 id 上限。计数不截断,只有 id 列表截断。</summary>
        const int UnselectableIdCap = 256;

        /// <summary>
        /// 按查询谓词选择。顺序是**解析 → 求值 → 清除 → 选中**,四步不能换。
        ///
        /// 求值必须先于清除:带 <c>Selected</c> 谓词的请求若先 <c>UnselectAll</c>,
        /// 就把自己的输入清掉了,匹配数恒为 0。<c>select_objects</c> 是先清后选,这里**不能照抄**。
        ///
        /// 符号解析(图层/材质)也在求值那一步抛,此时选择集还没被动过 —— 一个打错的图层名
        /// 不该留下「选择已经被清空一半」的现场。
        /// </summary>
        static SelectByQueryResult SelectByQuery(
            RhinoOperationContext context, SelectByQueryParameters parameters)
        {
            List<RhinoObject> matched = ObjectQueryOperations.MatchAll(context, parameters.ToQuery());

            bool replace = parameters.Replace ?? true;
            bool deselect = parameters.Deselect ?? false;
            if (replace && !deselect)
            {
                context.Document.Objects.UnselectAll();
            }

            var unselectable = new List<Guid>();
            foreach (RhinoObject item in matched)
            {
                context.ThrowIfCancelled();
                item.Select(!deselect);

                // 判后置状态,不判 Select 的返回值:后者对组对象回的是连带选中的个数,
                // 拿它当「成功与否」会把组里的对象误判成失败。
                if (!deselect && item.IsSelected(checkSubObjects: false) == 0)
                {
                    unselectable.Add(item.Id);
                }
            }

            context.Document.Views.Redraw();
            return new SelectByQueryResult
            {
                MatchedCount = matched.Count,
                SelectedCount = context.Document.Objects
                    .GetSelectedObjects(includeLights: false, includeGrips: false).Count(),
                UnselectableIds = unselectable.Take(UnselectableIdCap).ToArray(),
                UnselectableIdsTruncated = unselectable.Count > UnselectableIdCap,
            };
        }

        /// <summary>空 id 列表 = 整篇文档。显式给了 id 就逐个复核存在性,不静默跳过打错的那个。</summary>
        static IReadOnlyList<RhinoObject> Resolve(RhinoOperationContext context, Guid[] ids)
        {
            if (ids.Length == 0)
            {
                return context.Document.Objects.ToList();
            }
            return ids.Select(context.Require).ToList();
        }

        static MetricsResult Analyze(RhinoOperationContext context, IReadOnlyList<RhinoObject> items)
        {
            var metrics = new List<ObjectMetrics>();
            BoundingBox union = BoundingBox.Empty;

            foreach (RhinoObject item in items)
            {
                context.ThrowIfCancelled();
                metrics.Add(Measure(item, ref union));
            }

            return new MetricsResult
            {
                Objects = metrics.ToArray(),
                BoundingBoxMin = RhinoOperationSupport.FromPoint(union.Min),
                BoundingBoxMax = RhinoOperationSupport.FromPoint(union.Max),
                TotalLength = metrics.Sum(m => m.Length ?? 0),
                TotalArea = metrics.Sum(m => m.Area ?? 0),
                TotalVolume = metrics.Sum(m => m.Volume ?? 0),
            };
        }

        /// <summary>
        /// 定向包围盒。
        ///
        /// PCA 对**主轴不唯一**的输入(点、直线、平面对称体、近似球体)必须给确定性答案 ——
        /// 同一份几何两次调用给出不同朝向,会让下游的排版、包装、加工判断不可复现。
        /// 判据是体积:拟合出的盒子若没比世界轴盒小到 1% 以上,就当它没找到主轴,回落 World 并如实回报。
        /// </summary>
        static OrientedBoundingBoxResult OrientedBox(
            RhinoOperationContext context, GetOrientedBoundingBoxParameters parameters)
        {
            IReadOnlyList<RhinoObject> items = Resolve(context, parameters.Ids);

            BoundingBox worldBox = BoundingBox.Empty;
            foreach (RhinoObject item in items)
            {
                context.ThrowIfCancelled();
                worldBox.Union(item.Geometry?.GetBoundingBox(accurate: true) ?? BoundingBox.Empty);
            }
            double worldVolume = Volume(worldBox);

            Plane frame = Plane.WorldXY;
            OrientedBoundingBoxMode applied = OrientedBoundingBoxMode.World;

            if (parameters.Mode == OrientedBoundingBoxMode.Custom)
            {
                frame = ToPlane(parameters.CustomFrame!);
                applied = OrientedBoundingBoxMode.Custom;
            }
            else if (parameters.Mode == OrientedBoundingBoxMode.Pca && TryFitFrame(context, items, out Plane fitted))
            {
                BoundingBox candidate = Measure(items, fitted);
                // 严格小于才算改善;等于或更大说明拟合没找到真正的主轴。
                if (worldVolume > RhinoMath.ZeroTolerance && Volume(candidate) < worldVolume * 0.99)
                {
                    frame = fitted;
                    applied = OrientedBoundingBoxMode.Pca;
                }
            }

            BoundingBox local = applied == OrientedBoundingBoxMode.World ? worldBox : Measure(items, frame);
            Box box = applied == OrientedBoundingBoxMode.World
                ? new Box(Plane.WorldXY, worldBox)
                : new Box(frame, local);

            Guid[] persisted = parameters.PersistFrame == true ? Persist(context, items, box.Plane) : Array.Empty<Guid>();

            return new OrientedBoundingBoxResult
            {
                AppliedMode = applied.ToString(),
                Frame = FromPlane(box.Plane),
                Size = new Point3 { X = box.X.Length, Y = box.Y.Length, Z = box.Z.Length },
                Corners = box.GetCorners().Select(RhinoOperationSupport.FromPoint).ToArray(),
                Volume = box.X.Length * box.Y.Length * box.Z.Length,
                VolumeRatio = worldVolume > RhinoMath.ZeroTolerance
                    ? box.X.Length * box.Y.Length * box.Z.Length / worldVolume
                    : 1.0,
                PersistedTo = persisted,
            };
        }

        /// <summary>用采样点拟合主平面。点太少或共线时 Rhino 会拒绝,那正是「主轴不唯一」的情形。</summary>
        static bool TryFitFrame(
            RhinoOperationContext context, IReadOnlyList<RhinoObject> items, out Plane frame)
        {
            var points = new List<Point3d>();
            foreach (RhinoObject item in items)
            {
                context.ThrowIfCancelled();
                BoundingBox box = item.Geometry?.GetBoundingBox(accurate: true) ?? BoundingBox.Empty;
                if (box.IsValid) points.AddRange(box.GetCorners());
            }

            frame = Plane.WorldXY;
            return points.Count >= 3
                && Plane.FitPlaneToPoints(points, out frame) == PlaneFitResult.Success
                && frame.IsValid;
        }

        static BoundingBox Measure(IReadOnlyList<RhinoObject> items, Plane frame)
        {
            BoundingBox union = BoundingBox.Empty;
            foreach (RhinoObject item in items)
            {
                union.Union(item.Geometry?.GetBoundingBox(frame) ?? BoundingBox.Empty);
            }
            return union;
        }

        static double Volume(BoundingBox box) =>
            box.IsValid ? box.Diagonal.X * box.Diagonal.Y * box.Diagonal.Z : 0.0;

        /// <summary>写坐标系时复用属性补丁那条路径,语义与 UserString 的其余写入完全一致。</summary>
        static Guid[] Persist(RhinoOperationContext context, IReadOnlyList<RhinoObject> items, Plane frame)
        {
            var patch = new ObjectAttributesPatch
            {
                SetUserStrings = new Dictionary<string, string>
                {
                    [ObbKeyPrefix + "origin"] = Format(frame.Origin),
                    [ObbKeyPrefix + "xaxis"] = Format(frame.XAxis),
                    [ObbKeyPrefix + "yaxis"] = Format(frame.YAxis),
                },
            };
            patch.Validate();

            var written = new List<Guid>();
            foreach (RhinoObject item in items)
            {
                context.ThrowIfCancelled();
                ObjectAttributes attributes = item.Attributes.Duplicate();
                if (patch.Apply(context, attributes)
                    && context.Document.Objects.ModifyAttributes(item, attributes, quiet: true))
                {
                    written.Add(item.Id);
                }
            }
            return written.ToArray();
        }

        static string Format(Point3d p) => string.Join(",",
            p.X.ToString("R", System.Globalization.CultureInfo.InvariantCulture),
            p.Y.ToString("R", System.Globalization.CultureInfo.InvariantCulture),
            p.Z.ToString("R", System.Globalization.CultureInfo.InvariantCulture));

        static string Format(Vector3d v) => Format(new Point3d(v));

        static Plane ToPlane(Frame3 frame) => new Plane(
            frame.Origin.ToPoint(), frame.XAxis.ToVector(), frame.YAxis.ToVector());

        static Frame3 FromPlane(Plane plane) => new Frame3
        {
            Origin = RhinoOperationSupport.FromPoint(plane.Origin),
            XAxis = RhinoOperationSupport.FromPoint(new Point3d(plane.XAxis)),
            YAxis = RhinoOperationSupport.FromPoint(new Point3d(plane.YAxis)),
        };

        /// <summary>
        /// 单个对象的几何摘要,**与 <c>analyze_objects</c> 同一处实现**。
        /// 另写一份的话,同一个对象在两条算子里迟早会报出不同的面积,而那种错误无法自证。
        /// </summary>
        public static ObjectMetrics Summarize(RhinoObject item)
        {
            BoundingBox ignored = BoundingBox.Empty;
            return Measure(item, ref ignored);
        }

        static ObjectMetrics Measure(RhinoObject item, ref BoundingBox union)
        {
            GeometryBase geometry = item.Geometry;
            BoundingBox box = geometry?.GetBoundingBox(accurate: true) ?? BoundingBox.Empty;
            union.Union(box);

            var result = new ObjectMetrics
            {
                Id = item.Id,
                ObjectType = item.ObjectType.ToString(),
                BoundingBoxMin = RhinoOperationSupport.FromPoint(box.Min),
                BoundingBoxMax = RhinoOperationSupport.FromPoint(box.Max),
                Centroid = box.IsValid ? RhinoOperationSupport.FromPoint(box.Center) : null,
            };

            if (geometry is Curve curve)
            {
                result.Length = curve.GetLength();
                result.IsClosed = curve.IsClosed;
                if (curve.IsClosed && curve.IsPlanar())
                {
                    result.Area = AreaMassProperties.Compute(curve)?.Area;
                }
                return result;
            }

            Brep brep = geometry as Brep ?? (geometry as Extrusion)?.ToBrep();
            if (brep != null)
            {
                result.Area = AreaMassProperties.Compute(brep)?.Area;
                result.IsClosed = brep.IsSolid;
                if (brep.IsSolid)
                {
                    VolumeMassProperties volume = VolumeMassProperties.Compute(brep);
                    result.Volume = volume?.Volume;
                    if (volume != null) result.Centroid = RhinoOperationSupport.FromPoint(volume.Centroid);
                }
                return result;
            }

            if (geometry is Mesh mesh)
            {
                result.Area = AreaMassProperties.Compute(mesh)?.Area;
                result.IsClosed = mesh.IsClosed;
                if (mesh.IsClosed) result.Volume = VolumeMassProperties.Compute(mesh)?.Volume;
            }
            return result;
        }

        static SectionProfileResult Section(RhinoOperationContext context, SectionProfileParameters parameters)
        {
            Vector3d normal = parameters.PlaneNormal.ToVector();
            if (normal.IsZero)
            {
                throw new ArgumentException("'planeNormal' must not be a zero vector.");
            }
            var plane = new Plane(parameters.PlaneOrigin.ToPoint(), normal);
            double tolerance = context.ToleranceOr(parameters.Tolerance?.Absolute ?? 0);

            var curves = new List<Curve>();
            foreach (RhinoObject item in Resolve(context, parameters.Ids))
            {
                context.ThrowIfCancelled();
                curves.AddRange(SectionOf(item.Geometry, plane, tolerance));
            }

            var result = new SectionProfileResult
            {
                CurveCount = curves.Count,
                TotalLength = curves.Sum(c => c.GetLength()),
            };
            if (parameters.Bake == true && curves.Count > 0)
            {
                result.Ids = context.AddAll(curves, new ObjectAttributes());
            }
            return result;
        }

        static IEnumerable<Curve> SectionOf(GeometryBase geometry, Plane plane, double tolerance)
        {
            Brep brep = geometry as Brep ?? (geometry as Extrusion)?.ToBrep();
            if (brep != null
                && Intersection.BrepPlane(brep, plane, tolerance, out Curve[] brepCurves, out _)
                && brepCurves != null)
            {
                return brepCurves;
            }
            if (geometry is Mesh mesh)
            {
                Polyline[] polylines = Intersection.MeshPlane(mesh, plane);
                if (polylines != null) return polylines.Select(p => (Curve)p.ToNurbsCurve());
            }
            if (geometry is Curve curve)
            {
                CurveIntersections hits = Intersection.CurvePlane(curve, plane, tolerance);
                // 曲线与平面相交出的是点,不是截面曲线 —— 不硬凑,直接不贡献。
                if (hits != null) hits.Dispose();
            }
            return Enumerable.Empty<Curve>();
        }

        /// <summary>
        /// 按 <c>::</c> 逐级建层。**缺失的父层一并建出** —— 否则调用方要为一条深层路径先发好几次调用,
        /// 而中途失败会留下半截层树。
        /// </summary>
        static LayerResult CreateLayer(RhinoOperationContext context, CreateLayerParameters parameters)
        {
            if (string.IsNullOrWhiteSpace(parameters.FullPath))
            {
                throw new ArgumentException("'fullPath' must not be empty.");
            }

            string[] segments = parameters.FullPath.Split(
                new[] { Layer.PathSeparator }, StringSplitOptions.None);
            int parent = -1;
            string path = "";

            for (int i = 0; i < segments.Length; i++)
            {
                context.ThrowIfCancelled();
                path = i == 0 ? segments[i] : path + Layer.PathSeparator + segments[i];

                int index = context.Document.Layers.FindByFullPath(path, RhinoMath.UnsetIntIndex);
                if (index == RhinoMath.UnsetIntIndex)
                {
                    var layer = new Layer { Name = segments[i] };
                    if (parent >= 0) layer.ParentLayerId = context.Document.Layers[parent].Id;
                    // 颜色/可见性只施加在**叶层**上:中间层是顺手建出来的,不该被这次调用染色。
                    if (i == segments.Length - 1)
                    {
                        if (parameters.Color != null) layer.Color = parameters.Color.ToColor()!.Value;
                        layer.IsVisible = parameters.Visible ?? true;
                    }
                    index = context.Document.Layers.Add(layer);
                    if (index < 0)
                    {
                        throw new InvalidOperationException($"Failed to create layer '{path}'.");
                    }
                }
                parent = index;
            }
            return Describe(context.Document.Layers[parent]);
        }

        static LayerResult Describe(Layer layer) => new LayerResult
        {
            FullPath = layer.FullPath,
            Index = layer.Index,
            Id = layer.Id,
        };
    }
}
