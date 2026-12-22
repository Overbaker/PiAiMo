// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Rhino;
using Rhino.DocObjects;
using Rhino.Geometry;
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// 组合调查。**一次只读调用拿回「够做下一步决定」的证据**,而不是让调用方把
    /// get_document_summary + query_objects × N 的结果自己搬进上下文里再拼。
    ///
    /// 为什么不是把这些 section 塞进 <c>get_document_summary</c>:那条算子的语义是"这份文档长什么样",
    /// 它没有 selector、没有预算、也没有覆盖口径。把带 selector 的有界读取塞进去,
    /// 会让同一个算子在给不给 selector 时返回两种完全不同的东西,而现有调用方无从分辨。
    ///
    /// **三条不变量**,都是针对"摘要冒充完整"这一类失败写的:
    /// 一是每个 section 各自回报 matched / returned / omitted 与 <c>CompleteWithinQuery</c> ——
    /// 命中数大于返回数时绝不宣称完整;
    /// 二是拿不到的事实一律进 <c>Unknown</c>(单位没设、几何没有有效包围盒),不拿默认值冒充已知;
    /// 三是本版本未实现的 section 回报 <c>unsupported</c> 并列在同一份 coverage 里,
    /// 其余 section 照常可用 —— 一个 section 不支持不该让整次调查失败。
    ///
    /// 🔴 **世代不等于内容新鲜度**:<see cref="InvestigationObservation.LifecycleGeneration"/> 来自
    /// <see cref="RhinoTargetGenerations"/>,它只在 EffectSet 非空时推进,是**文档生命周期**计数,
    /// 不是几何内容 revision。因此本结果明确公布 <c>ContentRevisionKnown = false</c>:
    /// 同一个世代号**不能**证明几何没被外部改过。内容级校验是后续任务(3.3)的事,
    /// 在它到位之前,复用本快照做派发前的关键判断必须重新定向核验。
    ///
    /// 谓词与匹配器**整个复用** <see cref="ObjectQueryOperations"/>:调查与 query_objects/select_by_query
    /// 共用同一份判定,否则"调查说命中 12 个、选择却选中 9 个"这种分歧迟早出现,而它极难被发现。
    /// </summary>
    sealed class SceneInvestigationOperations : OperationGroup<RhinoOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.RhinoDocument;

        // —— 工程预算 ——
        //
        // 这些是**返回体预算**,不是覆盖完整性的定义。命中多少就报多少 matched,
        // 预算只决定 returned;两个数分开,调用方才能判断要不要续查。

        /// <summary>详细对象的默认上限(跨全部 selector 合计)。</summary>
        public const int DefaultDetailedObjects = 64;

        /// <summary>详细对象的硬上限。再大就该分多次定向查,而不是把整个文档塞进一次回执。</summary>
        public const int MaxDetailedObjects = 256;

        /// <summary>图层条目上限。306 层的真实工程文件在这个数以内,故默认不截断。</summary>
        public const int DefaultLayerCap = 512;

        /// <summary>一次调查最多几个 selector。更多说明该拆成两次有明确目的的调查。</summary>
        public const int MaxSelectors = 8;

        /// <summary>聚合分组(按类型/图层/材质)每组最多列几项;其余计入 <see cref="NamedCountGroup.Omitted"/>。</summary>
        public const int AggregateGroupCap = 64;

        /// <summary>材质与块实例明细的条目上限。它们逐条描述,比聚合贵得多。</summary>
        public const int DetailSectionCap = 32;

        /// <summary>
        /// 型材描述的对象上限。**比详细对象上限更小**:它要遍历 Brep 面、拟合轴线、算面积,
        /// 是本算子里唯一真正昂贵的一段,不该被一次宽泛的调查顺手拖进去。
        /// </summary>
        public const int ProfileCap = 12;

        /// <summary>单个对象最多回报几个平面面。超过说明该对象不是型材,再列下去也没有诊断价值。</summary>
        public const int PlanarFaceCap = 12;

        // —— 参数 ——

        /// <summary>
        /// 本算子公布的 section。**枚举而不是字符串**:枚举会进 schema 的 <c>enum</c>,
        /// 调用方因而看得见受理面,拼错的名字在绑定期就被拒,而不是安静地少查一段。
        ///
        /// <see cref="Materials"/> / <see cref="Profiles"/> / <see cref="BlockInstances"/> 自 3.2 起已实现。
        /// 早于该版本的宿主会把它们回成 <c>unsupported</c> 的 coverage 条目而不是错误 ——
        /// 那正是"其余 section 仍可用、不支持的那段明确带状态"所要求的形状,新增 section 时沿用它。
        /// </summary>
        public enum InvestigationSection
        {
            Document = 0,
            Layers = 1,
            Objects = 2,
            Materials = 3,
            Profiles = 4,
            BlockInstances = 5,
        }

        /// <summary>
        /// 一个具名 selector。<see cref="Key"/> 由调用方指定并原样回传 ——
        /// 一次调查里"源"和"目标"两组结果必须能被稳定区分,按下标对应在续查时会错位。
        /// </summary>
        public sealed class InvestigationSelector : IValidatableParameters
        {
            public string Key { get; set; } = "";

            /// <summary>
            /// 谓词整套复用 <c>query_objects</c>。**不接受它的 <c>Page</c>** ——
            /// 分页与本算子的详细对象预算是两套边界,同时存在会让 omitted 这个数说不清是谁截的。
            /// </summary>
            public ObjectQueryOperations.QueryObjectsParameters Query { get; set; } =
                new ObjectQueryOperations.QueryObjectsParameters();

            public void Validate()
            {
                if (string.IsNullOrWhiteSpace(Key))
                {
                    throw new ArgumentException("Each selector needs a non-empty 'Key'.");
                }
                if (Query == null)
                {
                    throw new ArgumentException($"Selector '{Key}' has no 'Query'.");
                }
                if (Query.Page != null)
                {
                    throw new ArgumentException(
                        $"Selector '{Key}' must not carry 'Query.Page'; the investigation budget bounds the result "
                            + "and a second paging boundary would make the omitted count ambiguous.");
                }
            }
        }

        /// <summary>
        /// 可空值类型是有意的:**schema 的 required 与绑定的实际要求必须一致**。
        /// 非空值类型会被 <c>OperationSchema</c> 判为 required 并公布出去,而绑定器对缺字段一律给默认值 ——
        /// 于是公布的"必填"根本不必填,调用方看到的受理面是假的。写成可空,两边就都是"可选"。
        ///
        /// (⚠ 嵌套的 <c>QueryObjectsParameters</c> 是 <c>query_objects</c> 的公布形状,本算子只是复用它。
        /// host-integration 9.1 made its Mode / Include* optional (query_objects@1.1.0), which changed this
        /// operation's parameter schema too, hence investigate_scene@1.1.0.)
        /// </summary>
        public sealed class InvestigateSceneParameters : IValidatableParameters
        {
            /// <summary>留空 = 轻量默认(文档事实 + 图层清单)。昂贵的对象读取必须显式请求。</summary>
            public InvestigationSection[]? Sections { get; set; }

            public InvestigationSelector[]? Selectors { get; set; }

            /// <summary>跨全部 selector 合计的详细对象上限。null / ≤0 用 <see cref="DefaultDetailedObjects"/>。</summary>
            public int? MaxDetailedObjects { get; set; }

            /// <summary>图层条目上限。null / ≤0 用 <see cref="DefaultLayerCap"/>。</summary>
            public int? MaxLayers { get; set; }

            public bool? IncludeUserStrings { get; set; }

            /// <summary>几何摘要要真算(长度/面积/体积/质心),默认关。</summary>
            public bool? IncludeGeometrySummary { get; set; }

            public void Validate()
            {
                InvestigationSection[] sections = Sections ?? Array.Empty<InvestigationSection>();
                string[] duplicateSections = sections
                    .GroupBy(x => x).Where(g => g.Count() > 1)
                    .Select(g => g.Key.ToString()).OrderBy(x => x, StringComparer.Ordinal).ToArray();
                if (duplicateSections.Length > 0)
                {
                    throw new ArgumentException(
                        "Duplicate section(s) in 'Sections': " + string.Join(", ", duplicateSections));
                }

                InvestigationSelector[] selectors = Selectors ?? Array.Empty<InvestigationSelector>();
                if (selectors.Length > MaxSelectors)
                {
                    throw new ArgumentException(
                        $"{selectors.Length} selectors exceed the per-investigation cap of {MaxSelectors}; "
                            + "split it into investigations with distinct purposes.");
                }

                string[] duplicateKeys = selectors
                    .Select(x => x?.Key ?? "")
                    .GroupBy(x => x, StringComparer.Ordinal).Where(g => g.Count() > 1)
                    .Select(g => g.Key).OrderBy(x => x, StringComparer.Ordinal).ToArray();
                if (duplicateKeys.Length > 0)
                {
                    throw new ArgumentException(
                        "Duplicate selector key(s): " + string.Join(", ", duplicateKeys));
                }

                // 给了 selector 却没请求 Objects,结果会是一次什么都没查的成功调用 ——
                // 静默的无操作比失败更坏,调用方没有任何迹象可循。
                if (selectors.Length > 0 && !sections.Contains(InvestigationSection.Objects))
                {
                    throw new ArgumentException(
                        "Selectors were supplied without requesting the 'Objects' section; "
                            + "add it or drop the selectors.");
                }

                if (MaxDetailedObjects > SceneInvestigationOperations.MaxDetailedObjects)
                {
                    throw new ArgumentException(
                        $"'MaxDetailedObjects' exceeds the cap of {SceneInvestigationOperations.MaxDetailedObjects}; "
                            + "read further detail through a targeted follow-up query.");
                }
            }
        }

        // —— 结果 ——

        /// <summary>这次观察是对**哪一个**目标做的。没有它,证据无法与后续派发绑在一起。</summary>
        public sealed class InvestigationIdentity
        {
            public Guid RunId { get; set; }
            public string TargetKind { get; set; } = "Rhino";
            public string DocumentName { get; set; } = "";
            public string DocumentPath { get; set; } = "";
            public string OperationVersion { get; set; } = "";
        }

        /// <summary>观察的时刻与新鲜度口径。**新鲜度在本版本是已知的弱** —— 如实公布,不含糊。</summary>
        public sealed class InvestigationObservation
        {
            public DateTimeOffset StartedAt { get; set; }
            public DateTimeOffset CompletedAt { get; set; }

            /// <summary>文档生命周期世代。只在 EffectSet 非空时推进。</summary>
            public long LifecycleGeneration { get; set; }

            /// <summary>
            /// 恒为 false:本版本没有内容级 revision。
            /// 字段留在这里是为了让调用方**必须**面对这件事,而不是看到一个世代号就当作内容未变。
            /// </summary>
            public bool ContentRevisionKnown { get; set; }

            /// <summary>新鲜度依据的名字,便于轨迹区分不同版本的调查证据。</summary>
            public string FreshnessBasis { get; set; } = "";

            public string ModelUnits { get; set; } = "";
            public bool ModelUnitsKnown { get; set; }
            public double AbsoluteTolerance { get; set; }
            public double AngleToleranceDegrees { get; set; }
            public bool ToleranceKnown { get; set; }
        }

        /// <summary>文档级事实。**不含图层数组** —— 图层是它自己的 section,同一份数据不在两处重复。</summary>
        public sealed class DocumentFacts
        {
            public int ObjectCount { get; set; }
            public int VisibleObjectCount { get; set; }
            public int BlockDefinitionObjectCount { get; set; }
            public int BlockDefinitionCount { get; set; }
            public int GroupCount { get; set; }
            public int LayerCount { get; set; }
            public string CurrentLayer { get; set; } = "";
        }

        public sealed class NamedCount
        {
            public string Name { get; set; } = "";
            public int Count { get; set; }
        }

        /// <summary>有界分组计数。<see cref="DistinctCount"/> 是**去重后的真实组数**,不是 Items 的长度。</summary>
        public sealed class NamedCountGroup
        {
            public NamedCount[] Items { get; set; } = Array.Empty<NamedCount>();
            public int DistinctCount { get; set; }
            public int Omitted { get; set; }
        }

        /// <summary>
        /// 一个 selector 的聚合事实。这是"有界"的核心:4,000 个命中对象不进上下文,
        /// 但"它们分布在哪些层、什么类型、哪些材质、整体占多大"进得去。
        /// </summary>
        public sealed class SelectorAggregate
        {
            public int VisibleCount { get; set; }
            public int HiddenByLayerCount { get; set; }
            public int LockedCount { get; set; }
            public int SelectedCount { get; set; }
            public int InBlockDefinitionCount { get; set; }
            public int BlockInstanceCount { get; set; }

            public NamedCountGroup ByObjectType { get; set; } = new NamedCountGroup();
            public NamedCountGroup ByLayer { get; set; } = new NamedCountGroup();
            public NamedCountGroup ByMaterial { get; set; } = new NamedCountGroup();

            /// <summary>
            /// 命中集合的**世界轴**包围盒并集。名字里写死 WorldAxis 是有意的:
            /// 它描述不了面、朝向、截面或立面覆盖 —— 用它宣称"立面已覆盖"正是要防的那类结论。
            /// 定向包围盒请走 get_oriented_bounding_box,面与型材端部是 3.2 的事。
            /// </summary>
            public Point3? WorldAxisBoundsMin { get; set; }
            public Point3? WorldAxisBoundsMax { get; set; }
            public bool WorldAxisBoundsKnown { get; set; }

            /// <summary>没有有效包围盒的命中对象数(几何缺失或退化)。它们是 unknown,不是 0。</summary>
            public int BoundsUnknownCount { get; set; }
        }

        // —— 明细 section 的 DTO(3.2) ——

        /// <summary>
        /// 一种**解析后**的材质,以及有多少命中对象落在它身上。
        /// 按解析结果而非对象字段归类:ByLayer/ByParent 的对象看的是继承来的那一份,
        /// 用对象字段归类会把同一种外观拆成几组,而调用方要判断的正是"它们看起来是不是一样"。
        /// </summary>
        public sealed class MaterialFacts
        {
            /// <summary>真实材质 id。解析不出材质时为空 Guid,且 <see cref="Resolved"/> 为 false。</summary>
            public Guid Id { get; set; }

            public string Name { get; set; } = "";

            /// <summary>ByObject / ByLayer / ByParent … 来自对象属性,解释这份材质是从哪继承的。</summary>
            public string[] Sources { get; set; } = Array.Empty<string>();

            public bool Resolved { get; set; }
            public ColorRgba? DiffuseColor { get; set; }
            public double? Transparency { get; set; }

            /// <summary>命中集合里有多少对象解析到这份材质。</summary>
            public int ObjectCount { get; set; }

            /// <summary>有界样例 id,供定向续查;**不是**全部对象。</summary>
            public Guid[] SampleObjectIds { get; set; } = Array.Empty<Guid>();
        }

        /// <summary>
        /// 一个块实例。块的身份、变换与**镜像**都在这里 ——
        /// 参考细节迁移最常踩的坑就是把镜像实例当成同向副本照抄。
        /// </summary>
        public sealed class BlockInstanceFacts
        {
            public Guid Id { get; set; }
            public Guid DefinitionId { get; set; }
            public string DefinitionName { get; set; } = "";

            /// <summary>块定义里有多少个对象。取不到时为 null,不填 0。</summary>
            public int? DefinitionObjectCount { get; set; }

            public bool TransformKnown { get; set; }
            public Point3? InsertionPoint { get; set; }

            /// <summary>实例坐标系的 X / Y 轴(已归一化)。<see cref="TransformKnown"/> 为 false 时为 null。</summary>
            public AnalysisSelectionLayerOperations.Frame3? Frame { get; set; }

            /// <summary>三根轴的长度 = 各向缩放。非均匀缩放在这里看得出来。</summary>
            public Point3? Scale { get; set; }

            /// <summary>变换行列式为负 = 镜像。照抄一个镜像实例会得到反向的构件。</summary>
            public bool Mirrored { get; set; }
        }

        /// <summary>
        /// 型材端部。<see cref="AngleToAxisDegrees"/> 是面法线与构件轴线的夹角:
        /// 0° 是平口,非 0 就是斜口 —— 整段缩放会破坏的正是这个角。
        /// </summary>
        public sealed class EndFaceFacts
        {
            public int FaceIndex { get; set; }
            public Point3 Normal { get; set; } = new Point3();
            public Point3? Centroid { get; set; }
            public double? Area { get; set; }
            public double AngleToAxisDegrees { get; set; }

            /// <summary>在文档角度容差内视为平口。容差本身在 Observation 里。</summary>
            public bool Square { get; set; }
        }

        public sealed class PlanarFaceFacts
        {
            public int FaceIndex { get; set; }
            public Point3 Normal { get; set; } = new Point3();
            public double? Area { get; set; }
        }

        /// <summary>
        /// 一个对象的型材/局部坐标描述。**面来自真实 Brep 拓扑,不来自包围盒** ——
        /// 用包围盒宣称面覆盖正是本 change 要防的那类结论。
        ///
        /// 轴线只有两种可信来源:Extrusion 自带的路径切线(精确),或对顶点拟合出的
        /// **占优**方向(细长构件才成立)。两者都不成立时 <see cref="AxisDetermined"/> 为 false
        /// 并给出原因,端部一栏随之为空 —— 不猜一个轴出来。
        /// </summary>
        public sealed class ProfileFacts
        {
            public Guid Id { get; set; }

            /// <summary>described | unsupported。</summary>
            public string Status { get; set; } = "";

            /// <summary>Status 为 unsupported 时的原因;否则空串。</summary>
            public string Unsupported { get; set; } = "";

            public string GeometryKind { get; set; } = "";
            public bool? IsValid { get; set; }
            public bool? IsSolid { get; set; }

            public int FaceCount { get; set; }
            public int PlanarFaceCount { get; set; }
            public PlanarFaceFacts[] PlanarFaces { get; set; } = Array.Empty<PlanarFaceFacts>();
            public int PlanarFacesOmitted { get; set; }

            public bool AxisDetermined { get; set; }

            /// <summary>extrusion-path | fitted-dominant-line。未确定时说明为什么。</summary>
            public string AxisSource { get; set; } = "";

            public AnalysisSelectionLayerOperations.Frame3? LocalFrame { get; set; }

            /// <summary>命中几何在局部坐标系下的三向尺寸;X 沿构件轴线。</summary>
            public Point3? LocalSize { get; set; }

            public double? AxisLength { get; set; }

            /// <summary>最多两个端面。轴线未确定时为空。</summary>
            public EndFaceFacts[] EndFaces { get; set; } = Array.Empty<EndFaceFacts>();
        }

        public sealed class SelectorFindings
        {
            public string Key { get; set; } = "";
            public int Matched { get; set; }
            public int Returned { get; set; }
            public int Omitted { get; set; }
            public bool CompleteWithinQuery { get; set; }
            public SelectorAggregate Aggregate { get; set; } = new SelectorAggregate();
            public ObjectQueryOperations.QueriedObject[] Objects { get; set; } =
                Array.Empty<ObjectQueryOperations.QueriedObject>();
        }

        /// <summary>
        /// 逐 section 的覆盖口径。**结果里每一个被请求的 section 都必须有一条**,
        /// 包括失败与不支持的 —— 没有条目和"完整覆盖"在回执上不能长得一样。
        /// </summary>
        public sealed class SectionCoverage
        {
            /// <summary>section 名;对象段逐 selector 一条,形如 <c>Objects:source</c>。</summary>
            public string Section { get; set; } = "";

            /// <summary>complete | partial | unsupported | unresolved | invalid。</summary>
            public string Status { get; set; } = "";

            public int Matched { get; set; }
            public int Returned { get; set; }
            public int Omitted { get; set; }
            public bool CompleteWithinQuery { get; set; }

            /// <summary>本次**确实拿不到**的事实(如 document.modelUnits),不是"值为空"。</summary>
            public string[] Unknown { get; set; } = Array.Empty<string>();

            /// <summary>Status 为 unsupported / unresolved / invalid 时说明原因;否则空串。</summary>
            public string Reason { get; set; } = "";
        }

        /// <summary>
        /// 字段顺序**是有意的**:先身份/观察/覆盖口径,再体量数据。
        ///
        /// 🔴 理由来自实测:回执经有界投影送进模型时,超预算的尾部会被截掉。原顺序把
        /// <see cref="Coverage"/> 排在最后,于是 2026-09-16 的真实调查回执在 8 KiB 投影上限下
        /// **恰好丢掉的就是 Coverage** —— 也就是"哪段完整、哪段 partial、哪段 unsupported、
        /// 哪些事实 unknown"这一整套语义。宁可截掉明细,也不能截掉解释明细的口径。
        ///
        /// 声明顺序只影响序列化顺序;<c>OperationSchema</c> 按名排序生成 schema,故不改 SchemaHash。
        /// </summary>
        public sealed class InvestigateSceneResult
        {
            public InvestigationIdentity Identity { get; set; } = new InvestigationIdentity();
            public InvestigationObservation Observation { get; set; } = new InvestigationObservation();

            /// <summary>
            /// 本次**实际查询**的 section(已展开默认值)。这是判断"某段有没有被查过"的**唯一**依据。
            ///
            /// 早先未请求的 section 回 null,靠 null 区分"没查"与"查了但没有"。2026-09-16 的 Web
            /// 契约核查实测发现那与算子公布的 ResultSchema 冲突:<c>OperationSchema</c> 不生成可空
            /// 类型,于是 schema 说 <c>Layers</c> 是 array、实际却收到 null。现在数组恒为数组,
            /// "有没有查过"由本字段与 <see cref="Coverage"/> 表达,两者都不需要 null。
            /// </summary>
            public string[] RequestedSections { get; set; } = Array.Empty<string>();

            public SectionCoverage[] Coverage { get; set; } = Array.Empty<SectionCoverage>();

            public string[] Warnings { get; set; } = Array.Empty<string>();

            /// <summary>文档事实恒返回:它总要算(单位/容差是任何结论的前提),也总是有用。</summary>
            public DocumentFacts Document { get; set; } = new DocumentFacts();

            /// <summary>未请求 Layers 时为空数组;**空数组不代表文档没有图层**,以 RequestedSections 为准。</summary>
            public DocumentObjectOperations.LayerInfo[] Layers { get; set; } =
                Array.Empty<DocumentObjectOperations.LayerInfo>();

            public SelectorFindings[] Selectors { get; set; } = Array.Empty<SelectorFindings>();

            public MaterialFacts[] Materials { get; set; } = Array.Empty<MaterialFacts>();

            public BlockInstanceFacts[] BlockInstances { get; set; } = Array.Empty<BlockInstanceFacts>();

            public ProfileFacts[] Profiles { get; set; } = Array.Empty<ProfileFacts>();
        }

        // —— 注册 ——

        /// <summary>
        /// 回执里公布的版本。与下面注册调用点的字面量**必须一致**,
        /// 由 <c>SceneInvestigationRegistrationGuardTests</c> 守住。
        /// </summary>
        public const string Version = "1.1.0";

        protected override void Register()
        {
            // 🔴 名字与版本必须是**字符串字面量**。parity 守卫扫的是注册调用点的正则
            // (见 RhinoMcpParityTests.EnumerateRegistrations),写成常量这条算子在守卫眼里
            // 根本不存在 —— 也就是目录可以悄悄长出上游没有、且没人登记理由的能力。
            Add<InvestigateSceneParameters, InvestigateSceneResult>(
                "investigate_scene", "1.1.0", OperationMutability.ReadOnly, Investigate);
        }

        // —— 实现 ——

        static InvestigateSceneResult Investigate(
            RhinoOperationContext context, InvestigateSceneParameters parameters)
        {
            DateTimeOffset startedAt = DateTimeOffset.UtcNow;

            InvestigationSection[] sections = parameters.Sections ?? Array.Empty<InvestigationSection>();
            if (sections.Length == 0)
            {
                // 默认轻量:先认识文档与图层。昂贵的对象读取必须被明确请求。
                sections = new[] { InvestigationSection.Document, InvestigationSection.Layers };
            }

            InvestigationSelector[] selectors = parameters.Selectors ?? Array.Empty<InvestigationSelector>();
            int detailBudget = parameters.MaxDetailedObjects is int wanted && wanted > 0
                ? Math.Min(wanted, MaxDetailedObjects)
                : DefaultDetailedObjects;
            int layerCap = parameters.MaxLayers is int layers && layers > 0 ? layers : DefaultLayerCap;

            var coverage = new List<SectionCoverage>();
            var warnings = new List<string>();
            var result = new InvestigateSceneResult();

            DocumentObjectOperations.DocumentSummaryResult summary = DocumentObjectOperations.Summarize(context);
            context.ThrowIfCancelled();

            result.Document = new DocumentFacts
            {
                ObjectCount = summary.ObjectCount,
                VisibleObjectCount = summary.VisibleObjectCount,
                BlockDefinitionObjectCount = summary.BlockDefinitionObjectCount,
                BlockDefinitionCount = summary.BlockDefinitionCount,
                GroupCount = summary.GroupCount,
                LayerCount = summary.LayerInfos.Length,
                CurrentLayer = summary.CurrentLayer,
            };

            if (sections.Contains(InvestigationSection.Document))
            {
                coverage.Add(new SectionCoverage
                {
                    Section = nameof(InvestigationSection.Document),
                    Status = "complete",
                    Matched = 1,
                    Returned = 1,
                    Omitted = 0,
                    CompleteWithinQuery = true,
                    Unknown = UnknownDocumentFacts(summary),
                });
            }

            if (sections.Contains(InvestigationSection.Layers))
            {
                DocumentObjectOperations.LayerInfo[] all = summary.LayerInfos;
                result.Layers = all.Take(layerCap).ToArray();
                int omitted = all.Length - result.Layers.Length;
                coverage.Add(new SectionCoverage
                {
                    Section = nameof(InvestigationSection.Layers),
                    Status = omitted == 0 ? "complete" : "partial",
                    Matched = all.Length,
                    Returned = result.Layers.Length,
                    Omitted = omitted,
                    CompleteWithinQuery = omitted == 0,
                    Reason = omitted == 0 ? "" : $"Layer budget {layerCap} reached; layers are ordered by full path.",
                });
            }

            var matchedAll = new List<RhinoObject>();
            var detailed = new List<RhinoObject>();
            if (sections.Contains(InvestigationSection.Objects))
            {
                result.Selectors = ReadSelectors(
                    context, selectors, detailBudget, parameters, coverage, warnings, matchedAll, detailed);
            }

            // 明细 section 只描述**已命中**的对象,不另外扫一遍宿主。
            // 请求了明细却没请求 Objects 是一个说不通的组合:没有命中集合就没有可描述的对象。
            bool haveMatches = sections.Contains(InvestigationSection.Objects);
            foreach (InvestigationSection section in sections)
            {
                if (section == InvestigationSection.Document
                    || section == InvestigationSection.Layers
                    || section == InvestigationSection.Objects)
                {
                    continue;
                }
                if (!haveMatches)
                {
                    coverage.Add(new SectionCoverage
                    {
                        Section = section.ToString(),
                        Status = "unresolved",
                        CompleteWithinQuery = false,
                        Reason = $"'{section}' describes matched objects; request the 'Objects' section with "
                            + "selectors to establish which objects it should describe.",
                    });
                    continue;
                }

                switch (section)
                {
                    case InvestigationSection.Materials:
                        result.Materials = DescribeMaterials(context, matchedAll, coverage);
                        break;
                    case InvestigationSection.BlockInstances:
                        result.BlockInstances = DescribeBlockInstances(context, matchedAll, coverage);
                        break;
                    case InvestigationSection.Profiles:
                        result.Profiles = DescribeProfiles(context, detailed, summary, coverage);
                        break;
                }
            }

            result.Identity = new InvestigationIdentity
            {
                RunId = context.RunId,
                TargetKind = "Rhino",
                DocumentName = summary.Name,
                DocumentPath = summary.Path,
                OperationVersion = Version,
            };
            result.Observation = Observe(context, summary, startedAt);
            result.RequestedSections = sections.Select(x => x.ToString())
                .OrderBy(x => x, StringComparer.Ordinal).ToArray();
            result.Coverage = coverage.ToArray();
            result.Warnings = warnings.ToArray();
            return result;
        }

        static InvestigationObservation Observe(
            RhinoOperationContext context,
            DocumentObjectOperations.DocumentSummaryResult summary,
            DateTimeOffset startedAt)
        {
            string units = summary.ModelUnits ?? "";
            // 按**字符串**判未知而不是比枚举成员:两个 RhinoCommon 目标(7.38 / 8.0)上
            // 未设单位的名字不保证一致,而这里要的只是"它有没有告诉我单位"。
            bool unitsKnown = units.Length > 0
                && !string.Equals(units, "None", StringComparison.OrdinalIgnoreCase)
                && !string.Equals(units, "Unset", StringComparison.OrdinalIgnoreCase);

            return new InvestigationObservation
            {
                StartedAt = startedAt,
                CompletedAt = DateTimeOffset.UtcNow,
                LifecycleGeneration = RhinoTargetGenerations.Current(context.Document.RuntimeSerialNumber),
                ContentRevisionKnown = false,
                FreshnessBasis = "lifecycle-generation-only",
                ModelUnits = unitsKnown ? units : "",
                ModelUnitsKnown = unitsKnown,
                AbsoluteTolerance = summary.AbsoluteTolerance,
                AngleToleranceDegrees = summary.AngleToleranceDegrees,
                ToleranceKnown = summary.AbsoluteTolerance > 0 && summary.AngleToleranceDegrees > 0,
            };
        }

        static string[] UnknownDocumentFacts(DocumentObjectOperations.DocumentSummaryResult summary)
        {
            var unknown = new List<string>();
            string units = summary.ModelUnits ?? "";
            if (units.Length == 0
                || string.Equals(units, "None", StringComparison.OrdinalIgnoreCase)
                || string.Equals(units, "Unset", StringComparison.OrdinalIgnoreCase))
            {
                unknown.Add("document.modelUnits");
            }
            if (summary.AbsoluteTolerance <= 0) unknown.Add("document.absoluteTolerance");
            if (summary.AngleToleranceDegrees <= 0) unknown.Add("document.angleToleranceDegrees");
            return unknown.ToArray();
        }

        static SelectorFindings[] ReadSelectors(
            RhinoOperationContext context,
            InvestigationSelector[] selectors,
            int detailBudget,
            InvestigateSceneParameters parameters,
            List<SectionCoverage> coverage,
            List<string> warnings,
            List<RhinoObject> matchedAll,
            List<RhinoObject> detailed)
        {
            if (selectors.Length == 0)
            {
                // 「还不知道该选哪些对象」是一个**合法的调查状态**,不是错误:
                // 文档与图层清单照常可用,而未解析的选择如实标出来 ——
                // 绝不用图层名或空间猜测冒充语义覆盖。
                coverage.Add(new SectionCoverage
                {
                    Section = nameof(InvestigationSection.Objects),
                    Status = "unresolved",
                    CompleteWithinQuery = false,
                    Reason = "No selectors were supplied. Inventory facts remain usable; "
                        + "object-level evidence requires observed selectors and cannot be inferred from names or bounds.",
                });
                return Array.Empty<SelectorFindings>();
            }

            bool includeUserStrings = parameters.IncludeUserStrings ?? false;
            bool includeGeometry = parameters.IncludeGeometrySummary ?? false;

            var findings = new List<SelectorFindings>();
            int remaining = detailBudget;

            foreach (InvestigationSelector selector in selectors)
            {
                context.ThrowIfCancelled();

                List<RhinoObject> matched;
                try
                {
                    matched = ObjectQueryOperations.MatchAll(context, selector.Query);
                }
                catch (ArgumentException ex)
                {
                    // 谓词解析失败(拼错的图层名、认不出的材质)。**不静默匹配空集**,
                    // 但也不因为一个 selector 就丢掉整次调查里其它 section 已经做完的工作 ——
                    // 这一条带 invalid 状态和原文消息回去,调用方一眼看得见该改哪里。
                    coverage.Add(new SectionCoverage
                    {
                        Section = nameof(InvestigationSection.Objects) + ":" + selector.Key,
                        Status = "invalid",
                        CompleteWithinQuery = false,
                        Reason = ex.Message,
                    });
                    warnings.Add($"Selector '{selector.Key}' was not applied: {ex.Message}");
                    continue;
                }

                int take = Math.Max(0, Math.Min(remaining, matched.Count));
                var described = new List<ObjectQueryOperations.QueriedObject>(take);
                for (int i = 0; i < take; i++)
                {
                    context.ThrowIfCancelled();
                    described.Add(ObjectQueryOperations.Describe(
                        context, matched[i], includeUserStrings, includeGeometry));
                    detailed.Add(matched[i]);
                }
                remaining -= take;

                // 跨 selector 去重:两个 selector 命中同一个对象时,它在明细 section 里只算一次,
                // 否则"有多少种材质"这类问题会因为选择器写法不同而给出不同答案。
                foreach (RhinoObject hit in matched)
                {
                    if (!matchedAll.Contains(hit)) matchedAll.Add(hit);
                }

                int omitted = matched.Count - take;
                var finding = new SelectorFindings
                {
                    Key = selector.Key,
                    Matched = matched.Count,
                    Returned = take,
                    Omitted = omitted,
                    CompleteWithinQuery = omitted == 0,
                    Objects = described.ToArray(),
                    Aggregate = Aggregate(context, matched),
                };
                findings.Add(finding);

                coverage.Add(new SectionCoverage
                {
                    Section = nameof(InvestigationSection.Objects) + ":" + selector.Key,
                    Status = omitted == 0 ? "complete" : "partial",
                    Matched = matched.Count,
                    Returned = take,
                    Omitted = omitted,
                    CompleteWithinQuery = omitted == 0,
                    Reason = omitted == 0
                        ? ""
                        : $"Detailed-object budget reached ({detailBudget} across all selectors); "
                            + "aggregate facts still cover every match.",
                });
            }

            return findings.ToArray();
        }

        /// <summary>
        /// 命中集合的聚合。**对每个命中对象都算**(不只是被详细返回的那些)——
        /// 否则"命中 4,000"与"分布"来自两个不同的集合,而回执上看不出这件事。
        /// </summary>
        static SelectorAggregate Aggregate(RhinoOperationContext context, List<RhinoObject> matched)
        {
            var aggregate = new SelectorAggregate();
            var byType = new Dictionary<string, int>(StringComparer.Ordinal);
            var byLayer = new Dictionary<string, int>(StringComparer.Ordinal);
            var byMaterial = new Dictionary<string, int>(StringComparer.Ordinal);

            bool hasBounds = false;
            BoundingBox union = default;

            foreach (RhinoObject item in matched)
            {
                context.ThrowIfCancelled();

                Layer layer = context.Document.Layers[item.Attributes.LayerIndex];
                bool hiddenByLayer = item.Attributes.Visible && !layer.IsVisible;
                if (item.Visible) aggregate.VisibleCount++;
                if (hiddenByLayer) aggregate.HiddenByLayerCount++;
                if (item.IsLocked) aggregate.LockedCount++;
                if (item.IsSelected(checkSubObjects: false) != 0) aggregate.SelectedCount++;
                if (item.IsInstanceDefinitionGeometry) aggregate.InBlockDefinitionCount++;
                if (item is InstanceObject) aggregate.BlockInstanceCount++;

                Add(byType, item.ObjectType.ToString());
                Add(byLayer, layer.FullPath);

                Material material = item.GetMaterial(frontMaterial: true);
                // 材质名为空时归到一个**明确的** unknown 组,不并进"默认材质"——
                // "没有材质"与"材质叫这个名字"是两件事。
                Add(byMaterial, string.IsNullOrEmpty(material?.Name) ? "(unknown)" : material!.Name);

                // accurate:false —— 聚合只要量级与范围;精确包围盒逐对象已由 Describe 给出。
                BoundingBox box = item.Geometry?.GetBoundingBox(accurate: false) ?? BoundingBox.Empty;
                if (box.IsValid)
                {
                    union = hasBounds ? BoundingBox.Union(union, box) : box;
                    hasBounds = true;
                }
                else
                {
                    aggregate.BoundsUnknownCount++;
                }
            }

            aggregate.ByObjectType = Group(byType);
            aggregate.ByLayer = Group(byLayer);
            aggregate.ByMaterial = Group(byMaterial);
            aggregate.WorldAxisBoundsKnown = hasBounds;
            aggregate.WorldAxisBoundsMin = hasBounds ? RhinoOperationSupport.FromPoint(union.Min) : null;
            aggregate.WorldAxisBoundsMax = hasBounds ? RhinoOperationSupport.FromPoint(union.Max) : null;
            return aggregate;
        }

        // —— 明细 section 的实现(3.2) ——

        /// <summary>
        /// 命中集合里出现过的**解析后**材质。按材质 id 归并,并记录它是从哪继承来的
        /// (ByObject / ByLayer / ByParent) —— 两个对象看起来一样但一个自带、一个跟层,
        /// 迁移时的处理方式完全不同。
        /// </summary>
        static MaterialFacts[] DescribeMaterials(
            RhinoOperationContext context, List<RhinoObject> matched, List<SectionCoverage> coverage)
        {
            var byMaterial = new Dictionary<Guid, MaterialFacts>();
            var sources = new Dictionary<Guid, HashSet<string>>();
            var samples = new Dictionary<Guid, List<Guid>>();

            foreach (RhinoObject item in matched)
            {
                context.ThrowIfCancelled();
                Material material = item.GetMaterial(frontMaterial: true);
                Guid key = material?.Id ?? Guid.Empty;

                if (!byMaterial.TryGetValue(key, out MaterialFacts facts))
                {
                    facts = new MaterialFacts
                    {
                        Id = key,
                        Name = material?.Name ?? "",
                        // 解析不出材质时,Name 为空**不代表**它叫空字符串,而是这件事未知。
                        Resolved = material != null,
                        DiffuseColor = material == null ? null : new ColorRgba
                        {
                            R = material.DiffuseColor.R,
                            G = material.DiffuseColor.G,
                            B = material.DiffuseColor.B,
                            A = material.DiffuseColor.A,
                        },
                        Transparency = material?.Transparency,
                    };
                    byMaterial[key] = facts;
                    sources[key] = new HashSet<string>(StringComparer.Ordinal);
                    samples[key] = new List<Guid>();
                }

                facts.ObjectCount++;
                sources[key].Add(item.Attributes.MaterialSource.ToString());
                if (samples[key].Count < 8) samples[key].Add(item.Id);
            }

            MaterialFacts[] ordered = byMaterial.Values
                .OrderByDescending(x => x.ObjectCount)
                .ThenBy(x => x.Name, StringComparer.Ordinal)
                .ThenBy(x => x.Id.ToString(), StringComparer.Ordinal)
                .Take(DetailSectionCap)
                .ToArray();

            foreach (MaterialFacts facts in ordered)
            {
                facts.Sources = sources[facts.Id].OrderBy(x => x, StringComparer.Ordinal).ToArray();
                facts.SampleObjectIds = samples[facts.Id].ToArray();
            }

            int omitted = Math.Max(0, byMaterial.Count - ordered.Length);
            coverage.Add(new SectionCoverage
            {
                Section = nameof(InvestigationSection.Materials),
                Status = omitted == 0 ? "complete" : "partial",
                Matched = byMaterial.Count,
                Returned = ordered.Length,
                Omitted = omitted,
                CompleteWithinQuery = omitted == 0,
                Unknown = ordered.Any(x => !x.Resolved)
                    ? new[] { "materials.unresolved" }
                    : Array.Empty<string>(),
                Reason = omitted == 0 ? "" : $"Material detail cap {DetailSectionCap} reached.",
            });
            return ordered;
        }

        /// <summary>
        /// 命中集合里的块实例。**镜像与非均匀缩放单独回报** ——
        /// 把镜像实例当同向副本照抄,得到的是方向相反的构件,而几何有效性检查发现不了这件事。
        /// </summary>
        static BlockInstanceFacts[] DescribeBlockInstances(
            RhinoOperationContext context, List<RhinoObject> matched, List<SectionCoverage> coverage)
        {
            var instances = new List<BlockInstanceFacts>();
            int total = 0;

            foreach (RhinoObject item in matched)
            {
                context.ThrowIfCancelled();
                if (!(item is InstanceObject instance)) continue;
                total++;
                if (instances.Count >= DetailSectionCap) continue;

                InstanceDefinition definition = instance.InstanceDefinition;
                var facts = new BlockInstanceFacts
                {
                    Id = item.Id,
                    DefinitionId = definition?.Id ?? Guid.Empty,
                    DefinitionName = definition?.Name ?? "",
                    DefinitionObjectCount = CountDefinitionObjects(definition),
                };

                Transform xform = instance.InstanceXform;
                var x = new Vector3d(xform.M00, xform.M10, xform.M20);
                var y = new Vector3d(xform.M01, xform.M11, xform.M21);
                var z = new Vector3d(xform.M02, xform.M12, xform.M22);
                facts.TransformKnown = x.IsValid && y.IsValid && z.IsValid;
                if (facts.TransformKnown)
                {
                    facts.InsertionPoint = new Point3 { X = xform.M03, Y = xform.M13, Z = xform.M23 };
                    facts.Scale = new Point3 { X = x.Length, Y = y.Length, Z = z.Length };
                    facts.Mirrored = xform.Determinant < 0;

                    Vector3d ux = x, uy = y;
                    ux.Unitize(); uy.Unitize();
                    facts.Frame = new AnalysisSelectionLayerOperations.Frame3
                    {
                        Origin = facts.InsertionPoint,
                        XAxis = new Point3 { X = ux.X, Y = ux.Y, Z = ux.Z },
                        YAxis = new Point3 { X = uy.X, Y = uy.Y, Z = uy.Z },
                    };
                }
                instances.Add(facts);
            }

            int omitted = Math.Max(0, total - instances.Count);
            coverage.Add(new SectionCoverage
            {
                Section = nameof(InvestigationSection.BlockInstances),
                Status = omitted == 0 ? "complete" : "partial",
                Matched = total,
                Returned = instances.Count,
                Omitted = omitted,
                CompleteWithinQuery = omitted == 0,
                Unknown = instances.Any(i => !i.TransformKnown)
                    ? new[] { "blockInstances.transform" }
                    : Array.Empty<string>(),
                Reason = omitted == 0 ? "" : $"Block-instance cap {DetailSectionCap} reached.",
            });
            return instances.ToArray();
        }

        /// <summary>定义里的对象数。取不到就是 null —— 0 是个合法的计数,不能拿来表达"不知道"。</summary>
        static int? CountDefinitionObjects(InstanceDefinition definition)
        {
            if (definition == null) return null;
            try { return definition.GetObjects()?.Length; }
            catch (Exception) { return null; }
        }

        /// <summary>
        /// 型材/局部坐标描述。**只对已详细返回的对象做**,因为它要遍历面、拟合轴线、算面积,
        /// 是本算子里唯一真正昂贵的一段。
        /// </summary>
        static ProfileFacts[] DescribeProfiles(
            RhinoOperationContext context,
            List<RhinoObject> detailed,
            DocumentObjectOperations.DocumentSummaryResult summary,
            List<SectionCoverage> coverage)
        {
            var facts = new List<ProfileFacts>();
            double angleTolerance = summary.AngleToleranceDegrees > 0 ? summary.AngleToleranceDegrees : 1.0;

            foreach (RhinoObject item in detailed)
            {
                context.ThrowIfCancelled();
                if (facts.Count >= ProfileCap) break;
                facts.Add(DescribeProfile(context, item, angleTolerance));
            }

            int omitted = Math.Max(0, detailed.Count - facts.Count);
            coverage.Add(new SectionCoverage
            {
                Section = nameof(InvestigationSection.Profiles),
                Status = omitted == 0 ? "complete" : "partial",
                Matched = detailed.Count,
                Returned = facts.Count,
                Omitted = omitted,
                CompleteWithinQuery = omitted == 0,
                Unknown = facts.Any(f => f.Status == "described" && !f.AxisDetermined)
                    ? new[] { "profiles.memberAxis" }
                    : Array.Empty<string>(),
                Reason = omitted == 0
                    ? ""
                    : $"Profile cap {ProfileCap} reached; it is deliberately smaller than the detailed-object budget "
                        + "because face traversal and axis fitting are the expensive part of this operation.",
            });
            return facts.ToArray();
        }

        static ProfileFacts DescribeProfile(
            RhinoOperationContext context, RhinoObject item, double angleToleranceDegrees)
        {
            var profile = new ProfileFacts { Id = item.Id, GeometryKind = item.ObjectType.ToString() };

            GeometryBase geometry = item.Geometry;
            Brep brep = geometry as Brep;
            Extrusion extrusion = geometry as Extrusion;
            if (brep == null && extrusion != null) brep = extrusion.ToBrep();

            if (brep == null)
            {
                profile.Status = "unsupported";
                profile.Unsupported =
                    $"'{profile.GeometryKind}' has no boundary representation to read faces from; "
                        + "profile and end-cut facts cannot be derived, and bounds must not be used to imply them.";
                return profile;
            }

            profile.Status = "described";
            profile.IsValid = brep.IsValid;
            profile.IsSolid = brep.IsSolid;
            profile.FaceCount = brep.Faces.Count;

            // 面来自真实拓扑。平面面各自回报法线与面积;非平面面只计入总数。
            var planar = new List<(int Index, Plane Plane, double? Area, Point3d? Centroid)>();
            for (int i = 0; i < brep.Faces.Count; i++)
            {
                context.ThrowIfCancelled();
                if (!brep.Faces[i].TryGetPlane(out Plane plane)) continue;
                AreaMassProperties properties = null;
                try { properties = AreaMassProperties.Compute(brep.Faces[i]); } catch (Exception) { }
                planar.Add((i, plane, properties?.Area, properties?.Centroid));
            }
            profile.PlanarFaceCount = planar.Count;
            profile.PlanarFaces = planar
                .Take(PlanarFaceCap)
                .Select(f => new PlanarFaceFacts
                {
                    FaceIndex = f.Index,
                    Normal = RhinoOperationSupport.FromPoint(new Point3d(f.Plane.Normal)),
                    Area = f.Area,
                })
                .ToArray();
            profile.PlanarFacesOmitted = Math.Max(0, planar.Count - profile.PlanarFaces.Length);

            if (!TryMemberAxis(brep, extrusion, out Line axis, out string axisSource, out string axisNote))
            {
                profile.AxisDetermined = false;
                profile.AxisSource = axisNote;
                return profile;
            }

            profile.AxisDetermined = true;
            profile.AxisSource = axisSource;
            profile.AxisLength = axis.Length;

            Vector3d direction = axis.Direction;
            direction.Unitize();
            var frame = new Plane(axis.From, direction);
            BoundingBox local = brep.GetBoundingBox(frame);
            profile.LocalFrame = new AnalysisSelectionLayerOperations.Frame3
            {
                Origin = RhinoOperationSupport.FromPoint(frame.Origin),
                XAxis = RhinoOperationSupport.FromPoint(new Point3d(frame.XAxis)),
                YAxis = RhinoOperationSupport.FromPoint(new Point3d(frame.YAxis)),
            };
            profile.LocalSize = local.IsValid
                ? new Point3
                {
                    X = local.Max.X - local.Min.X,
                    Y = local.Max.Y - local.Min.Y,
                    Z = local.Max.Z - local.Min.Z,
                }
                : null;

            // 端面 = 法线与轴线最接近平行的两个平面面,取沿轴投影的两个极端。
            // 斜口的法线与轴线不平行,所以判据是「相对其它面更平行」,不是「必须平行」。
            var candidates = planar
                .Select(f => new
                {
                    f.Index,
                    f.Plane,
                    f.Area,
                    f.Centroid,
                    Alignment = Math.Abs(f.Plane.Normal * direction),
                    Projection = new Vector3d(f.Centroid ?? f.Plane.Origin) * direction,
                })
                .Where(f => f.Alignment > 0.5)
                .OrderBy(f => f.Projection)
                .ToArray();

            if (candidates.Length >= 2)
            {
                var ends = new[] { candidates.First(), candidates.Last() };
                profile.EndFaces = ends.Select(f =>
                {
                    double angle = RhinoMath.ToDegrees(Vector3d.VectorAngle(f.Plane.Normal, direction));
                    // 法线方向不定,取到轴线的锐角偏差:0° 是平口。
                    double deviation = Math.Min(angle, 180.0 - angle);
                    return new EndFaceFacts
                    {
                        FaceIndex = f.Index,
                        Normal = RhinoOperationSupport.FromPoint(new Point3d(f.Plane.Normal)),
                        Centroid = f.Centroid == null ? null : RhinoOperationSupport.FromPoint(f.Centroid.Value),
                        Area = f.Area,
                        AngleToAxisDegrees = deviation,
                        Square = deviation <= angleToleranceDegrees,
                    };
                }).ToArray();
            }
            return profile;
        }

        /// <summary>
        /// 构件轴线。只有两种可信来源:
        /// Extrusion 自带的路径(**精确**),或对 Brep 顶点拟合出的直线且该方向确实占优。
        ///
        /// "占优"是必须的:立方体的顶点也能拟合出一条直线,但那个方向没有意义。
        /// 不占优时明确返回 false 并说明,而不是把一个任意方向当成构件轴。
        /// </summary>
        static bool TryMemberAxis(Brep brep, Extrusion extrusion, out Line axis, out string source, out string note)
        {
            axis = Line.Unset;
            source = "";
            note = "";

            if (extrusion != null)
            {
                axis = new Line(extrusion.PathStart, extrusion.PathEnd);
                if (axis.Length > RhinoMath.ZeroTolerance)
                {
                    source = "extrusion-path";
                    return true;
                }
            }

            var points = new List<Point3d>();
            foreach (BrepVertex vertex in brep.Vertices) points.Add(vertex.Location);
            if (points.Count < 3)
            {
                note = "too few vertices to fit a member axis";
                return false;
            }
            if (!Line.TryFitLineToPoints(points, out Line fitted) || fitted.Length <= RhinoMath.ZeroTolerance)
            {
                note = "no line could be fitted to this geometry's vertices";
                return false;
            }

            Vector3d direction = fitted.Direction;
            direction.Unitize();
            BoundingBox local = brep.GetBoundingBox(new Plane(fitted.From, direction));
            if (!local.IsValid)
            {
                note = "local extents are unavailable for the fitted direction";
                return false;
            }
            double along = local.Max.X - local.Min.X;
            double across = Math.Max(local.Max.Y - local.Min.Y, local.Max.Z - local.Min.Z);
            // 1.5 倍不是几何真理,是一个工程阈值:够细长才谈得上"构件轴"。
            if (!(along > across * 1.5))
            {
                note = "no dominant axis: the fitted direction is not sufficiently longer than the cross-section";
                return false;
            }

            axis = new Line(fitted.From + direction * local.Min.X, fitted.From + direction * local.Max.X);
            source = "fitted-dominant-line";
            return true;
        }

        static void Add(Dictionary<string, int> counts, string key) =>
            counts[key] = counts.TryGetValue(key, out int n) ? n + 1 : 1;

        /// <summary>按计数降序、同数按名字定序 —— 同一份文档两次调查必须给出同一个顺序。</summary>
        static NamedCountGroup Group(Dictionary<string, int> counts)
        {
            NamedCount[] items = counts
                .OrderByDescending(x => x.Value)
                .ThenBy(x => x.Key, StringComparer.Ordinal)
                .Take(AggregateGroupCap)
                .Select(x => new NamedCount { Name = x.Key, Count = x.Value })
                .ToArray();

            return new NamedCountGroup
            {
                Items = items,
                DistinctCount = counts.Count,
                Omitted = Math.Max(0, counts.Count - items.Length),
            };
        }
    }
}
