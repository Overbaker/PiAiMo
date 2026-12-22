// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Rhino;
using Rhino.Display;
using Rhino.DocObjects;
using Rhino.Geometry;
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// 显示状态的**观测**与**受控准备**(任务 6.2)。两条算子:
    /// <c>get_display_state</c>(只读,回答"有哪些视口、活动的是哪个、它是什么模式、相机在哪")与
    /// <c>prepare_viewport</c>(受控 view-preparation,按指定值设显示模式/相机/取景)。
    ///
    /// 🔴 **存在的理由是一次真实的交付失败**。2026-09-16 的对照(ROOT-CAUSE-20260916.md):
    /// Codex + rhinomcp 在同一个 F1 任务里取了 12 张可用图,因为它的取图原语每次都能带
    /// <c>displayMode</c> / <c>boxMin</c>+<c>boxMax</c> / <c>zoom</c>,另有独立的 <c>set_camera</c>。
    /// AiMo 的 <c>capture_viewport</c> 只有 <c>FitSelection</c>(要 Guid)与 <c>ZoomExtents</c>(整份文档),
    /// 既没有显示模式也没有任何相机控制 —— 于是"换个角度再看一眼"只能写任意 C#,
    /// 而按 design D7 任意代码恒为 <c>unknown</c> 效果,每写一次就扣掉一次**设计**修订预算。
    /// run `e9fffc16` 的三次设计修订因此全部耗在一个采集问题上,最终 blocked、无交付。
    ///
    /// 所以这里补的**不是一个"只改相机"的代码出口**,而是两条参数面可校验、效果可归因的算子:
    /// 只有受控算子的身份才能让 Cloud 侧把这次调用记进**显示恢复**而不是设计修订
    /// (`visual-policy.ts` 的 `isTrustedViewPreparation` 按算子名判定,不认模型自述)。
    /// 开一个自称"只改相机"的任意代码出口会让同一本账被一句注释绕开,两个方向都守不住。
    ///
    /// 🔴 **枚举视口必须用 <c>GetViewList(true, true)</c>**。2026-09-16 真机诊断
    /// (aimo-orchestration-efficiency/CAPTURE-DIAGNOSIS.md)记着这个坑:模型自己写的诊断代码用了
    /// <c>GetViewList(false, false)</c>,**返回空列表**,于是它据此断定"这份文档没有视口"并沿着
    /// 一条错误的假设继续往下走。那个空结果不是事实,是两个 <c>false</c> 把标准视图与布局页都排除掉了。
    /// 本组两条算子都只用 (true, true),并且在真的拿到空列表时明说"宿主返回了空列表",
    /// 而不是替调用方下"没有视口"的结论。
    ///
    /// **不做的事**:不激活视图、不改选择、不建不删任何对象、不碰未被指定的视口。
    /// 前三件靠实现约束,最后一件另有证据:<c>prepare_viewport</c> 在改动前后给**每一个**视口做指纹,
    /// 回执里逐名公布"除目标外还有谁变了"——声称"只影响指定视口"要能被证伪,才算数。
    /// </summary>
    sealed class DisplayControlOperations : OperationGroup<RhinoOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.RhinoDocument;

        /// <summary>
        /// 回执公布的版本。与注册调用点的字面量一致 —— 两者漂移会让轨迹里出现
        /// "按 1.0.0 的口径解释 1.1.0 的结果"这种无法察觉的错配(守卫见
        /// <c>DisplayControlRegistrationGuardTests</c>)。
        /// </summary>
        public const string DisplayStateVersion = "1.0.0";

        public const string PrepareViewportVersion = "1.0.0";

        /// <summary>可用显示模式的回报上限。自定义模式多的宿主能有几十条,不该把它们全塞进一次回执。</summary>
        public const int MaxDisplayModes = 64;

        /// <summary>取景对象集上限。再多就该给包围盒,而不是让一次调用去遍历整份文档的几何。</summary>
        public const int MaxFitIds = 256;

        /// <summary>视图名候选的回报上限 —— 报错信息本身也不能无限长。</summary>
        public const int MaxNameHints = 32;

        public const double MinZoom = 0.01;
        public const double MaxZoom = 100.0;

        /// <summary>镜头焦距的受理区间(毫米)。超出这个范围的值 Rhino 会自己截,而被截过的值不再是调用方要的那个。</summary>
        public const double MaxLensLengthMillimeters = 5000.0;

        // —— 参数 / 结果 ——
        //
        // 🔴 **schema 在注册期生成,本机跑不到**(两条插件都依赖 RhinoCommon,net8.0 测试工程引用不了)。
        // `OperationSchema.IsRequired` 把**非可空值类型**一律列进 `required`,所以可选参数一律写成
        // 可空值类型或引用类型;写成 `bool` / `double` / `Guid` 会让一个本意可选的字段在受理面上变成必填,
        // 而这件事要到真机注册时才看得见。

        /// <summary>
        /// 投影种类。用枚举而不是字符串:枚举会进 schema 的 <c>enum</c>,
        /// 拼错的值在绑定期就被拒,而不是安静地落到某个默认分支上。
        /// </summary>
        public enum ViewProjectionKind
        {
            Parallel = 0,
            Perspective = 1,
            TwoPointPerspective = 2,
        }

        /// <summary>世界坐标包围盒。两个角点都必填 —— 少一个就不是一个盒子。</summary>
        public sealed class WorldBoundsSpec
        {
            public Point3 Min { get; set; }
            public Point3 Max { get; set; }
        }

        public sealed class DisplayModeInfo
        {
            /// <summary>英文名。**设显示模式时用的就是它** —— 本地化名只用于给人看。</summary>
            public string EnglishName { get; set; } = "";
            public string LocalName { get; set; } = "";
            public Guid Id { get; set; }
            public bool SupportsShading { get; set; }
        }

        /// <summary>
        /// 一个视口的可观测状态。拿不到的事实一律留 null 并在 <see cref="Unknown"/> 里写明原因 ——
        /// 用默认值(原点相机、Wireframe)冒充已知,会让调用方基于一个从未被观测到的状态做决定。
        /// </summary>
        public sealed class ViewportState
        {
            /// <summary>活动视口名。这就是 <c>capture_viewport</c> 不给 ViewName 时会截到的那个视口。</summary>
            public string Name { get; set; } = "";
            public Guid Id { get; set; }

            /// <summary>
            /// 主视口名/id。布局页上激活了 detail 时,<c>Name</c> 是 detail 的而这里是页面的 ——
            /// 两者不等就说明"按名字找到的视图"和"实际会被截到的视口"不是同一个东西。
            /// </summary>
            public string MainViewportName { get; set; } = "";
            public Guid MainViewportId { get; set; }

            public bool IsActiveView { get; set; }
            public bool IsPageView { get; set; }

            /// <summary>显示模式英文名;null = 没观测到(宿主返回了 null 或读取抛错)。</summary>
            public string DisplayMode { get; set; }
            public string DisplayModeLocalName { get; set; }
            public Guid? DisplayModeId { get; set; }

            /// <summary><c>Parallel</c> / <c>Perspective</c> / <c>TwoPointPerspective</c>;null = 没观测到。</summary>
            public string Projection { get; set; }

            public bool CameraValid { get; set; }
            public Point3 CameraLocation { get; set; }
            public Point3 CameraTarget { get; set; }
            public Point3 CameraDirection { get; set; }
            public Point3 CameraUp { get; set; }

            /// <summary>35mm 等效焦距(毫米)。平行投影下无意义,回 null。</summary>
            public double? LensLengthMillimeters { get; set; }

            public int Width { get; set; }
            public int Height { get; set; }

            /// <summary>逐条说明**哪个事实没拿到、为什么**。空数组 = 上面每一项都是观测到的。</summary>
            public string[] Unknown { get; set; } = Array.Empty<string>();
        }

        public sealed class DisplayStateParameters : IValidatableParameters
        {
            /// <summary>按主视口名过滤(不区分大小写)。空 = 全部视口。</summary>
            public string ViewName { get; set; } = "";

            /// <summary>按视口 id 过滤。名字可能重复,id 不会 —— 有歧义时用它。</summary>
            public Guid? ViewportId { get; set; }

            public void Validate()
            {
                if (ViewportId != null && !string.IsNullOrWhiteSpace(ViewName))
                {
                    throw new ArgumentException(
                        "Give either 'ViewName' or 'ViewportId', not both: two filters that disagree have no defined answer.");
                }
                if (ViewportId == Guid.Empty)
                {
                    throw new ArgumentException("'ViewportId' must not be the empty GUID; omit it to list every viewport.");
                }
            }
        }

        public sealed class DisplayStateResult
        {
            public string Version { get; set; } = DisplayStateVersion;

            /// <summary>全局活动视图的活动视口名;空 = 宿主没有活动视图(见 <see cref="Unknown"/>)。</summary>
            public string ActiveViewName { get; set; } = "";
            public Guid ActiveViewportId { get; set; }
            public bool ActiveViewKnown { get; set; }

            /// <summary>本文档的视口总数(**不受过滤影响**)。</summary>
            public int ViewportCount { get; set; }

            /// <summary>给了 ViewName/ViewportId 时为 true;此时 <see cref="Viewports"/> 只含命中的那个。</summary>
            public bool Filtered { get; set; }

            public ViewportState[] Viewports { get; set; } = Array.Empty<ViewportState>();

            /// <summary>本宿主实际存在的显示模式。**设模式前先看这里** —— 名字随宿主与用户自定义而变。</summary>
            public DisplayModeInfo[] AvailableDisplayModes { get; set; } = Array.Empty<DisplayModeInfo>();
            public int AvailableDisplayModesOmitted { get; set; }

            public string[] Unknown { get; set; } = Array.Empty<string>();
        }

        /// <summary>
        /// 受控视图准备的参数面。**每一个字段都可选,但整体至少要请求一件事** ——
        /// 一次什么都不改的调用仍会被记进显示恢复预算,那是白白烧掉三次机会里的一次。
        ///
        /// 与 rhinomcp 的对照:<c>displayMode</c> → <see cref="DisplayMode"/>;
        /// <c>boxMin</c>/<c>boxMax</c> → <see cref="FitBounds"/>;<c>zoom</c> → <see cref="Zoom"/>;
        /// <c>set_camera</c> 的 location/target/projection → <see cref="CameraLocation"/> /
        /// <see cref="CameraTarget"/> / <see cref="Projection"/>。
        /// </summary>
        public sealed class PrepareViewportParameters : IValidatableParameters
        {
            /// <summary>目标视口的主视口名(不区分大小写)。空 = 活动视图,与 <c>capture_viewport</c> 一致。</summary>
            public string ViewName { get; set; } = "";

            /// <summary>
            /// 目标视口 id。**同名视图真实存在**:2026-09-16 的诊断里按名字取 `Perspective` 撞上重复名称
            /// 而失败,只能改按 id 去重。名字有歧义时本算子拒绝执行并让调用方改用这个字段。
            /// </summary>
            public Guid? ViewportId { get; set; }

            /// <summary>显示模式英文名(不区分大小写)。取值先用 <c>get_display_state</c> 看本宿主有哪些。</summary>
            public string DisplayMode { get; set; } = "";

            /// <summary>显示模式 id。与 <see cref="DisplayMode"/> 二选一。</summary>
            public Guid? DisplayModeId { get; set; }

            public ViewProjectionKind? Projection { get; set; }

            /// <summary>切到(两点)透视时的 35mm 等效焦距。不给就沿用该视口当前的焦距。</summary>
            public double? LensLengthMillimeters { get; set; }

            /// <summary>相机位置(世界坐标)。只给它时保持当前 target,方向随之重算。</summary>
            public Point3 CameraLocation { get; set; }

            /// <summary>相机目标点(世界坐标)。只给它时保持当前相机位置。</summary>
            public Point3 CameraTarget { get; set; }

            /// <summary>相机上方向。与视线方向平行会被拒 —— 那样的 up 没有定义,宿主只会给一个不可预测的结果。</summary>
            public Point3 CameraUp { get; set; }

            /// <summary>按给定世界包围盒取景。</summary>
            public WorldBoundsSpec FitBounds { get; set; }

            /// <summary>按这些对象的包围盒并集取景。</summary>
            public Guid[] FitIds { get; set; } = Array.Empty<Guid>();

            /// <summary>按文档可见几何的包围盒取景。**只有 true 才算请求**,false 与不给同义。</summary>
            public bool? FitDocumentExtents { get; set; }

            /// <summary>
            /// 取景系数,>1 更近。**必须与某种取景同时给** —— 脱离一个具体的盒子,"放大 1.25 倍"
            /// 在平行与透视下是两件不同的事,回报出去的数字也就没有可复现的含义。
            /// 实现上是把取景盒按 1/Zoom 绕中心缩放,不依赖 <c>Magnify</c> 那个语义随 mode 反转的重载。
            /// </summary>
            public double? Zoom { get; set; }

            public void Validate()
            {
                if (ViewportId != null && !string.IsNullOrWhiteSpace(ViewName))
                {
                    throw new ArgumentException("Give either 'ViewName' or 'ViewportId', not both.");
                }
                if (ViewportId == Guid.Empty)
                {
                    throw new ArgumentException("'ViewportId' must not be the empty GUID; omit it to use the active view.");
                }
                if (DisplayModeId != null && !string.IsNullOrWhiteSpace(DisplayMode))
                {
                    throw new ArgumentException("Give either 'DisplayMode' or 'DisplayModeId', not both.");
                }
                if (DisplayModeId == Guid.Empty)
                {
                    throw new ArgumentException("'DisplayModeId' must not be the empty GUID; omit it to leave the mode alone.");
                }

                RequireFinite(CameraLocation, nameof(CameraLocation));
                RequireFinite(CameraTarget, nameof(CameraTarget));
                RequireFinite(CameraUp, nameof(CameraUp));
                if (CameraUp != null && CameraUp.ToVector().IsZero)
                {
                    throw new ArgumentException("'CameraUp' must not be the zero vector.");
                }

                if (FitIds == null) FitIds = Array.Empty<Guid>();
                if (FitIds.Length > MaxFitIds)
                {
                    throw new ArgumentException(
                        $"'FitIds' carries {FitIds.Length} ids, over the {MaxFitIds} cap; pass 'FitBounds' instead of framing by enumeration.");
                }
                if (FitBounds != null)
                {
                    RequireFinite(FitBounds.Min, "FitBounds.Min");
                    RequireFinite(FitBounds.Max, "FitBounds.Max");
                    if (FitBounds.Min == null || FitBounds.Max == null)
                    {
                        throw new ArgumentException("'FitBounds' needs both 'Min' and 'Max'; one corner is not a box.");
                    }
                    if (FitBounds.Max.X < FitBounds.Min.X
                        || FitBounds.Max.Y < FitBounds.Min.Y
                        || FitBounds.Max.Z < FitBounds.Min.Z)
                    {
                        throw new ArgumentException("'FitBounds.Max' must be component-wise greater than or equal to 'FitBounds.Min'.");
                    }
                }

                int framings = (FitBounds != null ? 1 : 0) + (FitIds.Length > 0 ? 1 : 0) + (FitDocumentExtents == true ? 1 : 0);
                if (framings > 1)
                {
                    throw new ArgumentException(
                        "'FitBounds', 'FitIds' and 'FitDocumentExtents' are mutually exclusive; pick one framing source.");
                }

                if (Zoom != null)
                {
                    if (!IsFinite(Zoom.Value) || Zoom.Value < MinZoom || Zoom.Value > MaxZoom)
                    {
                        throw new ArgumentException($"'Zoom' must be a finite number in [{MinZoom}, {MaxZoom}].");
                    }
                    if (framings == 0)
                    {
                        throw new ArgumentException(
                            "'Zoom' needs a framing ('FitBounds', 'FitIds' or 'FitDocumentExtents'): it scales the framed box, "
                                + "so on its own there is nothing for the factor to be relative to.");
                    }
                }

                if (LensLengthMillimeters != null)
                {
                    if (!IsFinite(LensLengthMillimeters.Value)
                        || LensLengthMillimeters.Value <= 0
                        || LensLengthMillimeters.Value > MaxLensLengthMillimeters)
                    {
                        throw new ArgumentException(
                            $"'LensLengthMillimeters' must be a finite number in (0, {MaxLensLengthMillimeters}].");
                    }
                    if (Projection == null || Projection == ViewProjectionKind.Parallel)
                    {
                        throw new ArgumentException(
                            "'LensLengthMillimeters' only applies when switching to 'Perspective' or 'TwoPointPerspective'; "
                                + "a parallel projection has no lens.");
                    }
                }

                bool any = !string.IsNullOrWhiteSpace(DisplayMode)
                    || DisplayModeId != null
                    || Projection != null
                    || CameraLocation != null
                    || CameraTarget != null
                    || CameraUp != null
                    || framings > 0;
                if (!any)
                {
                    throw new ArgumentException(
                        "prepare_viewport was asked to change nothing. It is still charged to the display-recovery budget, "
                            + "so a no-op spends one of three attempts for nothing: name the display mode, camera or framing you want, "
                            + "or call get_display_state if you only need to observe.");
                }
            }

            static void RequireFinite(Point3 point, string name)
            {
                if (point == null) return;
                if (!IsFinite(point.X) || !IsFinite(point.Y) || !IsFinite(point.Z))
                {
                    throw new ArgumentException($"'{name}' must have finite X, Y and Z.");
                }
            }
        }

        public sealed class PrepareViewportResult
        {
            public string Version { get; set; } = PrepareViewportVersion;

            /// <summary>实际被改的那个视口。</summary>
            public string ViewName { get; set; } = "";
            public Guid ViewportId { get; set; }

            /// <summary>实际生效的动作:<c>DisplayMode</c> / <c>Projection</c> / <c>Camera</c> / <c>Framing</c>。</summary>
            public string[] Applied { get; set; } = Array.Empty<string>();

            public ViewportState Before { get; set; }
            public ViewportState After { get; set; }

            /// <summary>
            /// 除目标外的视口在本次调用前后是否逐一相同。**这是可证伪的证据,不是声明** ——
            /// 为 false 时 <see cref="ChangedOtherViewports"/> 逐名列出谁变了。
            /// </summary>
            public bool OtherViewportsUnchanged { get; set; }
            public int OtherViewportCount { get; set; }
            public string[] ChangedOtherViewports { get; set; } = Array.Empty<string>();

            /// <summary>选择集在本次调用前后是否相同。本算子不碰选择,这一位用来让那句话可被证伪。</summary>
            public bool SelectionUnchanged { get; set; }

            /// <summary>活动视图是否仍是原来那个。本算子**不激活**任何视图。</summary>
            public bool ActiveViewUnchanged { get; set; }

            /// <summary>做了但调用方没明说的事(比如退化包围盒被撑开)。空 = 没有这类事。</summary>
            public string[] Notes { get; set; } = Array.Empty<string>();
        }

        // —— 注册 ——

        protected override void Register()
        {
            // 名字与版本必须是**字符串字面量**:parity 守卫扫的是注册调用点本身的正则,
            // 写成常量这条算子在它眼里就不存在,于是目录能长出一条上游没有、
            // 也没人登记理由的能力,而全部 parity 断言照常全绿。
            //
            // ⚠ 同理,这一片注释里**不能**出现形如注册调用点的示例文本 —— 那个正则不区分代码与注释,
            // 一段举例会被它当成一条真的注册,于是 parity 报告里凭空多出一条叫不出名字的算子。
            // (本文件初版就这样多出过一条叫 `name` 的算子,三条 parity 断言当场变红。)
            Add<DisplayStateParameters, DisplayStateResult>(
                "get_display_state", "1.0.0", OperationMutability.ReadOnly,
                DescribeDisplayState);

            // **Mutating 而不是 ReadOnly**,尽管它一个对象都不建不删。
            // 理由不在 Rhino 侧而在 Cloud 侧:`visual-policy.ts` 的 `changesVisualResult()` 按
            // mutability 判断"这次调用是否让既有截图失效",标成只读就等于宣称"看图这件事不受影响",
            // 而事实恰恰相反 —— 改了显示模式或相机之后,先前那张图描述的已经不是当前视图了。
            // 见 design D7:view-preparation 必须失效受影响图像并计入**显示恢复**预算。
            Add<PrepareViewportParameters, PrepareViewportResult>(
                "prepare_viewport", "1.0.0", OperationMutability.Mutating,
                PrepareViewport);
        }

        // —— 只读观测 ——

        static DisplayStateResult DescribeDisplayState(RhinoOperationContext context, DisplayStateParameters parameters)
        {
            var unknown = new List<string>();
            RhinoView[] views = ViewList(context.Document);
            if (views.Length == 0)
            {
                // 空列表照实说是"宿主返回了空",不替调用方下"没有视口"的结论 ——
                // 那正是 CAPTURE-DIAGNOSIS 里模型踩的坑,只不过那次的空是 (false,false) 造出来的。
                unknown.Add("Viewports: GetViewList(true, true) returned no views; this host reports no viewport at all.");
            }

            RhinoView activeView = null;
            try
            {
                activeView = context.Document.Views.ActiveView;
            }
            catch (Exception ex)
            {
                unknown.Add("ActiveView: " + ex.GetType().Name);
            }

            var result = new DisplayStateResult
            {
                ViewportCount = views.Length,
                ActiveViewKnown = activeView != null,
                ActiveViewName = activeView?.ActiveViewport?.Name ?? "",
                ActiveViewportId = activeView?.ActiveViewport?.Id ?? Guid.Empty,
            };
            if (activeView == null && views.Length > 0)
            {
                unknown.Add("ActiveView: the host reports no active view even though viewports exist.");
            }

            IEnumerable<RhinoView> selected = views;
            bool filtered = parameters.ViewportId != null || !string.IsNullOrWhiteSpace(parameters.ViewName);
            if (filtered)
            {
                selected = new[] { Resolve(views, parameters.ViewName, parameters.ViewportId) };
            }

            result.Filtered = filtered;
            result.Viewports = selected.Select(view => Snapshot(view, activeView)).ToArray();

            DisplayModeDescription[] modes;
            try
            {
                modes = DisplayModeDescription.GetDisplayModes() ?? Array.Empty<DisplayModeDescription>();
            }
            catch (Exception ex)
            {
                modes = Array.Empty<DisplayModeDescription>();
                unknown.Add("AvailableDisplayModes: " + ex.GetType().Name);
            }

            // ⚠ **不 Dispose 这些描述符**。它们是 IDisposable,但同一个描述符可能正被某个视口引用
            // (`RhinoViewport.DisplayMode` 返回的就是同一族对象),释放它等于把原生句柄从宿主脚下抽走。
            // 代价是留下几个托管包装;把 Rhino 弄崩的代价不在一个量级上。
            DisplayModeInfo[] described = modes
                .Where(mode => mode != null)
                .Select(mode => new DisplayModeInfo
                {
                    EnglishName = mode.EnglishName ?? "",
                    LocalName = mode.LocalName ?? "",
                    Id = mode.Id,
                    SupportsShading = mode.SupportsShading,
                })
                .OrderBy(mode => mode.EnglishName, StringComparer.Ordinal)
                .ToArray();

            result.AvailableDisplayModes = described.Take(MaxDisplayModes).ToArray();
            result.AvailableDisplayModesOmitted = Math.Max(0, described.Length - MaxDisplayModes);
            result.Unknown = unknown.ToArray();
            return result;
        }

        // —— 受控准备 ——

        static PrepareViewportResult PrepareViewport(
            RhinoOperationContext context, PrepareViewportParameters parameters)
        {
            RhinoView[] views = ViewList(context.Document);
            RhinoView activeView = context.Document.Views.ActiveView;
            RhinoView view = string.IsNullOrWhiteSpace(parameters.ViewName) && parameters.ViewportId == null
                ? activeView ?? throw new InvalidOperationException(
                    "The target document has no active view; name the viewport explicitly with 'ViewName' or 'ViewportId'.")
                : Resolve(views, parameters.ViewName, parameters.ViewportId);

            RhinoViewport viewport = view.ActiveViewport
                ?? throw new InvalidOperationException("The requested view exposes no active viewport in this host.");

            int fitCount = parameters.FitIds?.Length ?? 0;
            bool wantsCamera = parameters.Projection != null
                || parameters.CameraLocation != null
                || parameters.CameraTarget != null
                || parameters.CameraUp != null
                || parameters.FitBounds != null
                || fitCount > 0
                || parameters.FitDocumentExtents == true;

            // 布局页本身是一张纸的正交视图,给它设相机/投影没有意义 —— 明确拒绝,不静默忽略。
            // detail 视口(页面上激活了 detail 时 ActiveViewport 就是它)是真三维视口,照常受理。
            if (wantsCamera && view is RhinoPageView && view.MainViewport != null && view.MainViewport.Id == viewport.Id)
            {
                throw new InvalidOperationException(
                    $"'{viewport.Name}' is a layout page viewport: its camera is the sheet of paper, so projection, camera and "
                        + "framing are not supported there. Activate a detail on the page and target that detail's viewport, "
                        + "or pick a model viewport. Display mode alone is still accepted on the page.");
            }

            // 显示模式**先解析后应用**:名字打错是最常见的一种失败,让它发生在任何改动之前。
            DisplayModeDescription requestedMode = ResolveDisplayMode(parameters);

            string targetKey = Key(view);
            Dictionary<string, ViewportState> beforeStates = SnapshotAll(views, view, activeView);
            var beforeFingerprints = beforeStates.ToDictionary(x => x.Key, x => Fingerprint(x.Value), StringComparer.Ordinal);
            string beforeSelection = SelectionFingerprint(context.Document);
            Guid beforeActive = activeView?.ActiveViewport?.Id ?? Guid.Empty;

            var applied = new List<string>();
            var notes = new List<string>();

            // 中途抛出时把这个视口还原回原样。存的是**投影本身**而不是几个参数,那是唯一能保证
            // "还原成原样"的东西(同一手法见 capture_viewport)。
            var restore = new ViewportInfo(viewport);
            DisplayModeDescription restoreMode = SafeDisplayMode(viewport);
            try
            {
                if (requestedMode != null)
                {
                    viewport.DisplayMode = requestedMode;
                    DisplayModeDescription confirmed = SafeDisplayMode(viewport);
                    if (confirmed == null || confirmed.Id != requestedMode.Id)
                    {
                        // 设了却没生效就是不支持,不是"差不多成了"。静默降级会让后面那张图
                        // 被当成"按 Rendered 拍的",而它其实还是线框。
                        throw new InvalidOperationException(
                            $"This host did not accept display mode '{requestedMode.EnglishName}' on viewport '{viewport.Name}'; "
                                + "the viewport still reports " + (confirmed?.EnglishName ?? "no mode") + ".");
                    }
                    applied.Add("DisplayMode");
                }

                if (parameters.Projection != null)
                {
                    ApplyProjection(viewport, parameters);
                    applied.Add("Projection");
                }

                if (parameters.CameraLocation != null || parameters.CameraTarget != null || parameters.CameraUp != null)
                {
                    ApplyCamera(context, viewport, parameters);
                    applied.Add("Camera");
                }

                if (parameters.FitBounds != null || fitCount > 0 || parameters.FitDocumentExtents == true)
                {
                    ApplyFraming(context, viewport, parameters, notes);
                    applied.Add("Framing");
                }

                view.Redraw();
            }
            catch
            {
                // handler 不自己造报告,但**必须**把这个视口放回去:半改的相机比没改更难诊断。
                // 咽喉点随后照常把这次调用记为失败。
                try
                {
                    viewport.SetViewProjection(restore, updateTargetLocation: true);
                    if (restoreMode != null) viewport.DisplayMode = restoreMode;
                    view.Redraw();
                }
                catch (Exception)
                {
                    // 还原失败不能吞掉原始异常 —— 原因才是调用方要看的那个。
                }
                throw;
            }

            RhinoView[] after = ViewList(context.Document);
            Dictionary<string, ViewportState> afterStates =
                SnapshotAll(after, view, context.Document.Views.ActiveView);

            string[] changedOthers = afterStates
                .Where(entry => entry.Key != targetKey)
                .Where(entry => !beforeFingerprints.TryGetValue(entry.Key, out string previous)
                    || previous != Fingerprint(entry.Value))
                .Select(entry => entry.Value.Name)
                .Concat(beforeFingerprints.Keys
                    .Where(key => key != targetKey && !afterStates.ContainsKey(key))
                    .Select(key => beforeStates[key].Name + " (gone)"))
                .OrderBy(x => x, StringComparer.Ordinal)
                .ToArray();

            ViewportState afterTarget = afterStates.TryGetValue(targetKey, out ViewportState observed)
                ? observed
                : Snapshot(view, context.Document.Views.ActiveView);

            return new PrepareViewportResult
            {
                ViewName = afterTarget.Name,
                ViewportId = afterTarget.Id,
                Applied = applied.ToArray(),
                Before = beforeStates.TryGetValue(targetKey, out ViewportState previousTarget) ? previousTarget : null,
                After = afterTarget,
                OtherViewportsUnchanged = changedOthers.Length == 0,
                OtherViewportCount = Math.Max(0, after.Length - 1),
                ChangedOtherViewports = changedOthers,
                SelectionUnchanged = SelectionFingerprint(context.Document) == beforeSelection,
                ActiveViewUnchanged = (context.Document.Views.ActiveView?.ActiveViewport?.Id ?? Guid.Empty) == beforeActive,
                Notes = notes.ToArray(),
            };
        }

        static void ApplyProjection(RhinoViewport viewport, PrepareViewportParameters parameters)
        {
            ViewProjectionKind kind = parameters.Projection.Value;
            bool changed;
            if (kind == ViewProjectionKind.Parallel)
            {
                changed = viewport.ChangeToParallelProjection(symmetricFrustum: true);
            }
            else
            {
                double lens = parameters.LensLengthMillimeters ?? SafeLensLength(viewport) ?? 0;
                if (!(lens > 0))
                {
                    // 不编一个 50mm 出来:调用方要的是一个确定的取景,而默认值会让两次相同请求
                    // 在不同视口上给出不同的画面。
                    throw new InvalidOperationException(
                        $"Viewport '{viewport.Name}' reports no usable 35mm lens length, so a perspective projection cannot be "
                            + "derived from its current state; pass 'LensLengthMillimeters' explicitly.");
                }
                changed = kind == ViewProjectionKind.TwoPointPerspective
                    ? viewport.ChangeToTwoPointPerspectiveProjection(lens)
                    : viewport.ChangeToPerspectiveProjection(symmetricFrustum: true, lensLength: lens);
            }
            if (!changed)
            {
                throw new InvalidOperationException(
                    $"This host refused to change viewport '{viewport.Name}' to {kind}; the projection is unchanged.");
            }
        }

        static void ApplyCamera(
            RhinoOperationContext context, RhinoViewport viewport, PrepareViewportParameters parameters)
        {
            if (parameters.CameraLocation != null || parameters.CameraTarget != null)
            {
                // 两端一起设。只给一端时另一端沿用当前值 —— 于是"方向"永远是 target - location,
                // 不需要调用方去猜 SetCameraLocation 的 updateTargetLocation 该填什么。
                Point3d location = parameters.CameraLocation != null
                    ? parameters.CameraLocation.ToPoint()
                    : viewport.CameraLocation;
                Point3d target = parameters.CameraTarget != null
                    ? parameters.CameraTarget.ToPoint()
                    : viewport.CameraTarget;
                if (!location.IsValid || !target.IsValid)
                {
                    throw new InvalidOperationException(
                        $"Viewport '{viewport.Name}' has no valid camera to complete the missing half of the request; "
                            + "pass both 'CameraLocation' and 'CameraTarget'.");
                }
                if (location.DistanceTo(target) <= context.ToleranceOr(0))
                {
                    throw new ArgumentException(
                        "'CameraLocation' and 'CameraTarget' coincide within the document tolerance; that gives no view direction.");
                }
                viewport.SetCameraLocations(target, location);
            }

            if (parameters.CameraUp != null)
            {
                Vector3d up = parameters.CameraUp.ToVector();
                Vector3d direction = viewport.CameraDirection;
                if (direction.IsValid && !direction.IsZero
                    && Vector3d.CrossProduct(up, direction).IsTiny(RhinoMath.ZeroTolerance))
                {
                    throw new ArgumentException(
                        "'CameraUp' is parallel to the view direction; an up vector along the line of sight has no defined roll.");
                }
                viewport.CameraUp = up;
            }
        }

        static void ApplyFraming(
            RhinoOperationContext context, RhinoViewport viewport,
            PrepareViewportParameters parameters, List<string> notes)
        {
            BoundingBox box;
            if (parameters.FitBounds != null)
            {
                box = new BoundingBox(parameters.FitBounds.Min.ToPoint(), parameters.FitBounds.Max.ToPoint());
            }
            else if (parameters.FitIds.Length > 0)
            {
                box = BoundingBox.Empty;
                foreach (Guid id in parameters.FitIds)
                {
                    context.ThrowIfCancelled();
                    // Require 而不是"找不到就跳过":少了一个对象的取景与调用方要的取景不是同一件事,
                    // 而它在图上完全看不出来。
                    RhinoObject item = context.Require(id);
                    BoundingBox itemBox = item.Geometry?.GetBoundingBox(accurate: true) ?? BoundingBox.Empty;
                    if (itemBox.IsValid) box.Union(itemBox);
                }
                if (!box.IsValid)
                {
                    throw new InvalidOperationException(
                        "None of the requested 'FitIds' yields a valid bounding box; there is nothing to frame.");
                }
            }
            else
            {
                box = context.Document.Objects.BoundingBoxVisible;
                if (!box.IsValid)
                {
                    throw new InvalidOperationException(
                        "The document reports no valid bounding box for visible geometry; there is nothing to frame.");
                }
            }

            if (parameters.Zoom != null)
            {
                // 缩放取景盒而不是调 Magnify:后者的 mode 参数在平行/透视下切换的是两种不同的机制,
                // 同一个系数因而给不出可复现的画面。按 1/Zoom 缩盒子在两种投影下含义一致。
                Point3d center = box.Center;
                double scale = 1.0 / parameters.Zoom.Value;
                box = new BoundingBox(
                    center + (box.Min - center) * scale,
                    center + (box.Max - center) * scale);
            }

            if (box.Diagonal.Length <= RhinoMath.ZeroTolerance)
            {
                // 退化盒子(单点、或被 Zoom 缩没了)在宿主里会直接失败。撑开到一个可见尺寸,
                // **并把这件事写进 Notes** —— 调用方要能知道它拿到的取景不完全是它给的那个。
                double margin = Math.Max(context.ToleranceOr(0) * 10, 1e-6);
                box.Inflate(margin);
                notes.Add($"The requested framing box was degenerate; inflated by {margin.ToString("R", CultureInfo.InvariantCulture)} model units to make it framable.");
            }

            if (!viewport.ZoomBoundingBox(box))
            {
                throw new InvalidOperationException(
                    $"This host refused to frame viewport '{viewport.Name}' onto the requested bounding box.");
            }
        }

        static DisplayModeDescription ResolveDisplayMode(PrepareViewportParameters parameters)
        {
            bool wantsName = !string.IsNullOrWhiteSpace(parameters.DisplayMode);
            if (!wantsName && parameters.DisplayModeId == null) return null;

            DisplayModeDescription[] modes = DisplayModeDescription.GetDisplayModes() ?? Array.Empty<DisplayModeDescription>();
            DisplayModeDescription match = wantsName
                ? modes.FirstOrDefault(mode => mode != null
                    && string.Equals(mode.EnglishName, parameters.DisplayMode.Trim(), StringComparison.OrdinalIgnoreCase))
                : modes.FirstOrDefault(mode => mode != null && mode.Id == parameters.DisplayModeId.Value);

            if (match == null)
            {
                // 明确的"本宿主没有这个模式"+ 它实际有哪些。显示模式的名字随 Rhino 版本和用户自定义而变,
                // 让调用方去猜等于逼它写任意代码枚举一遍 —— 那正是本算子要消掉的回合。
                string requested = wantsName ? $"'{parameters.DisplayMode}'" : parameters.DisplayModeId.Value.ToString();
                string[] available = modes
                    .Where(mode => mode != null)
                    .Select(mode => mode.EnglishName ?? "")
                    .OrderBy(x => x, StringComparer.Ordinal)
                    .Take(MaxNameHints)
                    .ToArray();
                throw new ArgumentException(
                    $"This host has no display mode {requested}. Available: {string.Join(", ", available)}"
                        + (available.Length < modes.Length ? ", …" : "")
                        + ". Call get_display_state for the full list with ids.");
            }
            return match;
        }

        // —— 观测辅助 ——

        /// <summary>
        /// 🔴 **两个 true 不能改**。<c>GetViewList(false, false)</c> 会返回空列表,
        /// 而空列表读起来像"这份文档没有视口" —— 2026-09-16 的真机诊断正是这样把自己引偏的。
        /// </summary>
        static RhinoView[] ViewList(RhinoDoc document) =>
            document.Views.GetViewList(includeStandardViews: true, includePageViews: true) ?? Array.Empty<RhinoView>();

        /// <summary>视图的稳定键。用主视口 id:名字会重复,而 detail 激活会让活动视口 id 变。</summary>
        static string Key(RhinoView view) =>
            (view.MainViewport?.Id ?? view.ActiveViewport?.Id ?? Guid.Empty).ToString("N");

        /// <summary>
        /// 给每个视口做一份快照,按 <see cref="Key"/> 索引。
        ///
        /// **不用 <c>ToDictionary</c>**:主视口 id 理论上唯一,但"理论上唯一"在这条链路上不够 ——
        /// 重复键会让 <c>ToDictionary</c> 抛异常,而这一抛发生在 handler 里、undo 记录已经开着,
        /// 咽喉点随后会回滚(见本文件顶部对空 undo 记录的说明)。为了一个索引把用户的上一步撤掉,
        /// 不划算。重复就带序号收下,证据照常可比。
        ///
        /// <paramref name="target"/> 若不在列表里(宿主给出的活动视图没被 <c>GetViewList</c> 列出)
        /// 也单独收进来,否则它会被后面的比对当成"另一个视口变了"。
        /// </summary>
        static Dictionary<string, ViewportState> SnapshotAll(
            RhinoView[] views, RhinoView target, RhinoView activeView)
        {
            var states = new Dictionary<string, ViewportState>(StringComparer.Ordinal);
            foreach (RhinoView view in views)
            {
                string key = Key(view);
                if (states.ContainsKey(key))
                {
                    int suffix = 2;
                    while (states.ContainsKey(key + "#" + suffix)) suffix++;
                    key += "#" + suffix;
                }
                states[key] = Snapshot(view, activeView);
            }
            string targetKey = Key(target);
            if (!states.ContainsKey(targetKey)) states[targetKey] = Snapshot(target, activeView);
            return states;
        }

        static RhinoView Resolve(RhinoView[] views, string name, Guid? id)
        {
            RhinoView[] matches = id != null
                ? views.Where(view => (view.MainViewport?.Id ?? Guid.Empty) == id.Value
                    || (view.ActiveViewport?.Id ?? Guid.Empty) == id.Value).ToArray()
                : views.Where(view => string.Equals(
                    view.MainViewport?.Name ?? "", (name ?? "").Trim(), StringComparison.OrdinalIgnoreCase)).ToArray();

            if (matches.Length == 1) return matches[0];

            string[] known = views
                .Select(view => $"{view.MainViewport?.Name ?? ""} [{view.MainViewport?.Id ?? Guid.Empty}]")
                .OrderBy(x => x, StringComparer.Ordinal)
                .Take(MaxNameHints)
                .ToArray();

            if (matches.Length == 0)
            {
                throw new ArgumentException(
                    (id != null ? $"No viewport with id {id.Value}" : $"No view named '{name}'")
                        + $" in the target document. Known viewports: {string.Join("; ", known)}.");
            }

            // 同名视图是真实存在的(2026-09-16 诊断里按名字取 Perspective 就撞上了)。
            // 随便挑第一个会让"我改的是哪个视口"变成不可知 —— 宁可拒绝,并给出可直接使用的 id。
            throw new ArgumentException(
                $"'{name}' matches {matches.Length} viewports in the target document; pass 'ViewportId' instead. "
                    + $"Candidates: {string.Join("; ", known)}.");
        }

        static ViewportState Snapshot(RhinoView view, RhinoView activeView)
        {
            var unknown = new List<string>();
            RhinoViewport viewport = view.ActiveViewport;
            RhinoViewport main = view.MainViewport;

            var state = new ViewportState
            {
                Name = viewport?.Name ?? "",
                Id = viewport?.Id ?? Guid.Empty,
                MainViewportName = main?.Name ?? "",
                MainViewportId = main?.Id ?? Guid.Empty,
                IsPageView = view is RhinoPageView,
                IsActiveView = activeView != null && activeView.RuntimeSerialNumber == view.RuntimeSerialNumber,
            };

            if (viewport == null)
            {
                unknown.Add("Viewport: the host returned a view with no active viewport.");
                state.Unknown = unknown.ToArray();
                return state;
            }

            DisplayModeDescription mode = SafeDisplayMode(viewport);
            if (mode == null)
            {
                unknown.Add("DisplayMode: the viewport reports no display mode.");
            }
            else
            {
                state.DisplayMode = mode.EnglishName;
                state.DisplayModeLocalName = mode.LocalName;
                state.DisplayModeId = mode.Id;
            }

            try
            {
                // 两点透视也满足 IsPerspectiveProjection,所以必须先问它 —— 顺序反了会把
                // TwoPointPerspective 报成 Perspective,而那是两种不同的相机。
                state.Projection = viewport.IsParallelProjection ? "Parallel"
                    : viewport.IsTwoPointPerspectiveProjection ? "TwoPointPerspective"
                    : viewport.IsPerspectiveProjection ? "Perspective"
                    : null;
                if (state.Projection == null)
                {
                    unknown.Add("Projection: the viewport reports neither a parallel nor a perspective frustum.");
                }
            }
            catch (Exception ex)
            {
                unknown.Add("Projection: " + ex.GetType().Name);
            }

            try
            {
                state.CameraValid = viewport.IsValidCamera;
                if (state.CameraValid)
                {
                    state.CameraLocation = RhinoOperationSupport.FromPoint(viewport.CameraLocation);
                    state.CameraTarget = RhinoOperationSupport.FromPoint(viewport.CameraTarget);
                    state.CameraDirection = RhinoOperationSupport.FromPoint(new Point3d(viewport.CameraDirection));
                    state.CameraUp = RhinoOperationSupport.FromPoint(new Point3d(viewport.CameraUp));
                }
                else
                {
                    unknown.Add("Camera*: the viewport reports an invalid camera.");
                }
            }
            catch (Exception ex)
            {
                unknown.Add("Camera*: " + ex.GetType().Name);
            }

            double? lens = SafeLensLength(viewport);
            if (lens != null && state.Projection != "Parallel")
            {
                state.LensLengthMillimeters = lens;
            }

            try
            {
                state.Width = viewport.Size.Width;
                state.Height = viewport.Size.Height;
            }
            catch (Exception ex)
            {
                unknown.Add("Width/Height: " + ex.GetType().Name);
            }

            state.Unknown = unknown.ToArray();
            return state;
        }

        static DisplayModeDescription SafeDisplayMode(RhinoViewport viewport)
        {
            try
            {
                return viewport.DisplayMode;
            }
            catch (Exception)
            {
                return null;
            }
        }

        static double? SafeLensLength(RhinoViewport viewport)
        {
            try
            {
                double lens = viewport.Camera35mmLensLength;
                return lens > 0 && !double.IsInfinity(lens) && !double.IsNaN(lens) ? lens : (double?)null;
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// <summary>
        /// 一个视口的可比较指纹。覆盖的正是本算子能改的那几件事加上尺寸 ——
        /// "没动过别的视口"这句话要能被证伪,指纹就必须包含所有会被动到的字段。
        /// </summary>
        static string Fingerprint(ViewportState state) => string.Join("|", new[]
        {
            state.Id.ToString("N"),
            state.MainViewportId.ToString("N"),
            state.Name,
            state.DisplayModeId?.ToString("N") ?? "-",
            state.Projection ?? "-",
            Format(state.CameraLocation),
            Format(state.CameraTarget),
            Format(state.CameraUp),
            state.LensLengthMillimeters?.ToString("R", CultureInfo.InvariantCulture) ?? "-",
            state.Width.ToString(CultureInfo.InvariantCulture),
            state.Height.ToString(CultureInfo.InvariantCulture),
        });

        static string Format(Point3 point) => point == null
            ? "-"
            : string.Concat(
                point.X.ToString("R", CultureInfo.InvariantCulture), ",",
                point.Y.ToString("R", CultureInfo.InvariantCulture), ",",
                point.Z.ToString("R", CultureInfo.InvariantCulture));

        /// <summary>选择集指纹。本算子不碰选择,这个值用来让回执里那句话可被证伪。</summary>
        static string SelectionFingerprint(RhinoDoc document)
        {
            try
            {
                return string.Join(" ", document.Objects
                    .GetSelectedObjects(includeLights: false, includeGrips: false)
                    .Select(item => item.Id.ToString("N"))
                    .OrderBy(x => x, StringComparer.Ordinal));
            }
            catch (Exception ex)
            {
                // 拿不到就回一个**每次都不同**的哨兵:让 SelectionUnchanged 变成 false,
                // 而不是用"两次都失败"伪装成"没变过"。
                return "unknown:" + ex.GetType().Name + ":" + Guid.NewGuid().ToString("N");
            }
        }

        static bool IsFinite(double value) => !double.IsNaN(value) && !double.IsInfinity(value);
    }
}
