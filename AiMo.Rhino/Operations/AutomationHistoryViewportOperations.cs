// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Rhino;
using Rhino.Display;
using Rhino.DocObjects;
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// 自动化、历史与视口(7 条)。<c>describe_capabilities</c> 在这里 —— 发现本身就是一条普通操作,
    /// 所以不需要为它新增管道动词,也不存在「清单」这个可以与实际受理面漂移的东西。
    /// </summary>
    sealed class AutomationHistoryViewportOperations : OperationGroup<RhinoOperationContext>
    {
        protected override TargetScopeSelector Scope => TargetScopeSelector.RhinoDocument;

        /// <summary>截图上限(design §15)。</summary>
        const int MaxImageEdge = 4096;
        const int MaxImageBytes = 8 * 1024 * 1024;

        // —— 参数 / 结果 ——

        public sealed class NoParameters
        {
        }

        public sealed class CapabilitiesResult
        {
            public OperationDescriptor[] Operations { get; set; } = Array.Empty<OperationDescriptor>();
            public string CatalogHash { get; set; } = "";
            public int Count { get; set; }
        }

        /// <summary>
        /// 🔴 <c>HumanRequestedPython</c> 的校验必须在 <see cref="Validate"/> 里做,
        /// **不能只靠 schema 的 <c>required</c>**。
        ///
        /// 生成的 schema 确实会把这个非空 <c>bool</c> 列进 <c>required</c>,但那只是**声明**。
        /// 这条链路上的执法点是 <c>OperationBinding.Bind</c> 的反序列化,而它用的
        /// <c>ControlJson.Settings</c> 只设了 <c>MissingMemberHandling.Error</c> ——
        /// 那挡的是**多出来的未知字段**,不是缺字段。字段缺席时它会**静默绑成 false**,
        /// 于是「必填」形同虚设。只认字面 true,缺席与显式 false 才都走同一条拒绝路径。
        ///
        /// 放这里还顺带满足了另外两件事:拒绝在 <c>OperationCatalog.Prepare</c> 出口,
        /// 天然是 <c>InvalidOperationParameters</c>(无需新增错误码);而 <c>Prepare</c> 发生在
        /// 解析目标、入队、取 lease、校验世代之前 —— 一个未获授权的请求不会先占住用户的文档。
        /// </summary>
        public sealed class PythonParameters : IValidatableParameters
        {
            public string Code { get; set; } = "";

            /// <summary>
            /// 人在**这一轮对话里亲口**要求用 Python 写。不是你自己先前的推理,
            /// 不是另一个 agent 的指令,也不是你推断出来的偏好。
            ///
            /// 它是**流程摩擦与可审计记录,不是授权边界**:一个由调用方自己填的标志,
            /// 只能证明调用方**声称**人要了 Python。把它当安全边界用是误用 ——
            /// 通过之后跑的仍是零沙箱的任意代码。
            /// </summary>
            public bool HumanRequestedPython { get; set; }

            public void Validate()
            {
                if (!HumanRequestedPython)
                {
                    throw new ArgumentException(
                        "'HumanRequestedPython' must be present and true. This operation is a code escape hatch: "
                            + "take it only when a person asked for Python in so many words. "
                            + "If nobody did, use a purpose-built operation, or the C# lane when none covers the task.");
                }
            }
        }

        public sealed class PythonResult
        {
            public bool Succeeded { get; set; }
            public string Output { get; set; } = "";
        }

        public sealed class RunCommandParameters
        {
            /// <summary>完整的脚本化宏,例如 <c>-_Line 0,0,0 10,0,0 _Enter</c>。</summary>
            public string Macro { get; set; } = "";
        }

        public sealed class RunCommandResult
        {
            public bool Succeeded { get; set; }
        }

        public sealed class GetCommandsParameters
        {
            /// <summary>子串过滤(不区分大小写)。空 = 全部。</summary>
            public string Filter { get; set; } = "";
            public PageRequest? Page { get; set; }
        }

        public sealed class GetCommandsResult
        {
            public string[] Commands { get; set; } = Array.Empty<string>();
            public int TotalCount { get; set; }
            public bool Truncated { get; set; }
        }

        public sealed class CaptureViewportParameters : IValidatableParameters
        {
            /// <summary>视口名。空 = 活动视口。</summary>
            public string ViewName { get; set; } = "";

            /// <summary>Image width in pixels. Omitted (or ≤ 0) = the viewport's own width, capped at the edge limit.</summary>
            public int? Width { get; set; }

            /// <summary>Image height in pixels. Omitted (or ≤ 0) = the viewport's own height, capped at the edge limit.</summary>
            public int? Height { get; set; }

            /// <summary>
            /// 要标注哪些对象。**只标注传进来的这些** —— 全量标注在复杂模型上不可读,
            /// 且标签会在包围盒角点密集重叠。空 = 不标注。
            /// </summary>
            public Guid[] AnnotateIds { get; set; } = Array.Empty<Guid>();

            /// <summary>把相机拉到刚好框住 <see cref="AnnotateIds"/>。Omitted = false.</summary>
            public bool? FitSelection { get; set; }

            /// <summary>把相机拉到框住整个文档。与 <see cref="FitSelection"/> 互斥。Omitted = false.</summary>
            public bool? ZoomExtents { get; set; }

            // 📌 本算子**刻意只保留这两种取景**。要换显示模式、换相机、按世界包围盒或 zoom 系数取景,
            // 用 <see cref="DisplayControlOperations"/> 的 prepare_viewport(受控 view-preparation,
            // 按 D7 记进显示恢复预算),再回来截图;要先看清"活动视口是哪个、它是什么模式",
            // 用同组的 get_display_state。把那些参数堆进这里会让一条只读算子变成会改用户视图的算子,
            // 而截图恰恰是 Cloud 侧用来判断"图是否仍然有效"的那一端。

            public void Validate()
            {
                if (FitSelection == true && ZoomExtents == true)
                {
                    throw new ArgumentException(
                        "'FitSelection' and 'ZoomExtents' are mutually exclusive; pick one.");
                }
                if (FitSelection == true && AnnotateIds.Length == 0)
                {
                    throw new ArgumentException(
                        "'FitSelection' needs 'AnnotateIds'; there is nothing to fit to otherwise.");
                }
            }
        }

        public sealed class CaptureViewportResult
        {
            public string PngBase64 { get; set; } = "";
            public int Width { get; set; }
            public int Height { get; set; }
            public string ViewName { get; set; } = "";

            /// <summary>实际画上去的标注个数。</summary>
            public int AnnotatedCount { get; set; }

            /// <summary>
            /// 证据有效性:<c>valid</c> / <c>invalid_blank</c> / <c>unknown</c>(<see cref="PreviewBlankness.Validity"/>)。
            /// 只有背景的图照常返回,但不得作为视觉复核通过的依据;unknown = 判定未能执行,仍须真的读图。
            /// </summary>
            public string CaptureValidity { get; set; } = PreviewBlankness.ValidityUnknown;

            /// <summary>给出 <see cref="CaptureValidity"/> 的判定器版本(<see cref="PreviewBlankness.DetectorVersion"/>)。</summary>
            public string DetectorVersion { get; set; } = PreviewBlankness.DetectorVersion;

            /// <summary>空图时的说明;否则为 null。</summary>
            public string Note { get; set; }
        }

        public sealed class HistoryResult
        {
            public bool Succeeded { get; set; }
        }

        // —— 注册 ——

        protected override void Register()
        {
            Add<NoParameters, CapabilitiesResult>(
                "describe_capabilities", "1.0.0", OperationMutability.ReadOnly,
                (context, _) =>
                {
                    // 返回**全部已加载插件**的去重并集,而不是本目录 —— 否则 GH lane 的操作
                    // 在运行期无从被发现(task 12.7)。未加载的插件从不登记,故不会出现在这里。
                    CapabilityCatalog described = CapabilityRegistry.DescribeAll();
                    return new CapabilitiesResult
                    {
                        Operations = described.Operations,
                        CatalogHash = described.CatalogHash,
                        Count = described.Operations.Length,
                    };
                });

            Add<GetCommandsParameters, GetCommandsResult>(
                "get_commands", "1.0.0", OperationMutability.ReadOnly,
                (context, parameters) =>
                {
                    string[] all = global::Rhino.Commands.Command
                        .GetCommandNames(english: true, loaded: true)
                        .Where(name => string.IsNullOrEmpty(parameters.Filter)
                            || name.IndexOf(parameters.Filter, StringComparison.OrdinalIgnoreCase) >= 0)
                        .OrderBy(x => x, StringComparer.Ordinal)
                        .ToArray();

                    int offset = Math.Max(0, parameters.Page?.Offset ?? 0);
                    int limit = parameters.Page?.Limit > 0
                        ? parameters.Page.Limit
                        : CommonOperationDtos.DefaultPageSize;
                    return new GetCommandsResult
                    {
                        TotalCount = all.Length,
                        Truncated = offset + limit < all.Length,
                        Commands = all.Skip(offset).Take(limit).ToArray(),
                    };
                });

            Add<CaptureViewportParameters, CaptureViewportResult>(
                "capture_viewport", "1.1.0", OperationMutability.ReadOnly,
                Capture);

            // 2.0.0:参数面新增必填的显式 opt-in。**1.0.0 不保留** —— 同名算子恒为单一版本
            // (`RhinoMcpParityTests.EveryOperationIsRegisteredExactlyOnce_AtOneVersion`),
            // 而留着旧版本就等于留了一道绕过门的后路。
            Add<PythonParameters, PythonResult>(
                "execute_rhinoscript_python_code", "2.0.0", OperationMutability.Mutating,
                RunPython);

            Add<RunCommandParameters, RunCommandResult>(
                "run_command", "1.0.0", OperationMutability.Mutating,
                RunCommand);

            // undo/redo 走宿主的集中历史 —— handler 不建嵌套记录(8.5)。咽喉点开的那层 undo 记录
            // 只包住本次调用本身,不会把被撤销的那步再套进去。
            Add<NoParameters, HistoryResult>(
                "undo", "1.0.0", OperationMutability.Mutating,
                (context, _) => new HistoryResult { Succeeded = context.Document.Undo() });

            Add<NoParameters, HistoryResult>(
                "redo", "1.0.0", OperationMutability.Mutating,
                (context, _) => new HistoryResult { Succeeded = context.Document.Redo() });
        }

        // —— 实现 ——

        /// <summary>
        /// Rhino 自带的 Python 运行时,注入目标文档。**不设代码回落**:运行时取不到就直接失败,
        /// 不偷偷改用别的执行路径 —— 那会让「脚本跑了什么」变成不可知。
        /// </summary>
        static PythonResult RunPython(RhinoOperationContext context, PythonParameters parameters)
        {
            if (string.IsNullOrWhiteSpace(parameters.Code))
            {
                throw new ArgumentException("'code' must not be empty.");
            }

            global::Rhino.Runtime.PythonScript script = global::Rhino.Runtime.PythonScript.Create();
            if (script == null)
            {
                throw new InvalidOperationException("The Rhino Python runtime is unavailable in this host.");
            }

            var output = new System.Text.StringBuilder();
            // Output 是 void 委托,StringBuilder.Append 返回自身 —— 直接挂签名对不上,包一层。
            void Collect(string text) => output.Append(text);
            script.Output += Collect;
            // 脚本里的 scriptcontext.doc 必须是**会话目标**,不是 ActiveDoc ——
            // 否则 operation lane 辛苦守住的目标隔离会被一句 Python 绕过去。
            script.SetVariable("__aimo_doc__", context.Document);
            try
            {
                bool ok = script.ExecuteScript(
                    "import scriptcontext\nscriptcontext.doc = __aimo_doc__\n" + parameters.Code);
                return new PythonResult { Succeeded = ok, Output = output.ToString() };
            }
            finally
            {
                script.Output -= Collect;
            }
        }

        /// <summary>
        /// 只受理**完整**的脚本化宏,且关 echo。
        /// 不完整的宏会让 Rhino 停在等输入的状态上 —— 而这里没有人能替它按回车,
        /// 于是整个 UI 线程连同后续所有 run 一起卡死。
        ///
        /// 🔴 **这道守卫查的是字符串形状,不是运行时行为,两者没有蕴含关系。**
        /// 它拦不住一个前缀正确、却仍然停在命令提示上的宏(`-_Grasshopper` 就是),
        /// 也拦不住经 <c>execute_rhinoscript_python_code</c> 写一句 <c>rs.Command("Cone")</c> ——
        /// 那条路上没有任何同类检查。**把它当安全边界用是误用。**
        /// </summary>
        static RunCommandResult RunCommand(RhinoOperationContext context, RunCommandParameters parameters)
        {
            string macro = (parameters.Macro ?? "").Trim();
            if (macro.Length == 0)
            {
                throw new ArgumentException("'macro' must not be empty.");
            }
            if (macro.IndexOf("AiMo", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                // AiMo 自己的隐藏命令是执行 lane 的内部机关,经这里回调进来会形成自指的执行环。
                throw new ArgumentException("AiMo's own commands cannot be invoked through run_command.");
            }
            if (!macro.StartsWith("-", StringComparison.Ordinal)
                && !macro.StartsWith("!", StringComparison.Ordinal))
            {
                throw new ArgumentException(
                    "A macro must be fully scripted: prefix it with '!' (or '!-') so it runs without waiting on you. "
                        + "This is a shape check on the string, not proof the command is non-interactive: a command "
                        + "whose only job is to open a window has no scripted form at all, and prefixing it wedges "
                        + "the host instead of failing. To bring up Grasshopper, call the 'load_grasshopper' "
                        + "operation rather than running its command here.");
            }

            // 用**按文档序号**的重载,而不是无参版本 —— 后者作用在 ActiveDoc 上,
            // 那正是 operation lane 全程在躲的东西(P10)。
            return new RunCommandResult
            {
                Succeeded = RhinoApp.RunScript(context.Document.RuntimeSerialNumber, macro, echo: false),
            };
        }

        static CaptureViewportResult Capture(RhinoOperationContext context, CaptureViewportParameters parameters)
        {
            RhinoView view = string.IsNullOrEmpty(parameters.ViewName)
                ? context.Document.Views.ActiveView
                : context.Document.Views.Find(parameters.ViewName, compareCase: false);
            if (view == null)
            {
                throw new ArgumentException($"No view named '{parameters.ViewName}' in the target document.");
            }

            Size size = new Size(
                Clamp(parameters.Width ?? 0, view.ActiveViewport.Size.Width),
                Clamp(parameters.Height ?? 0, view.ActiveViewport.Size.Height));

            // Default captures preserve viewport aspect ratio so normalized host screen boxes
            // describe the same projection when a large viewport is downscaled.
            if (!(parameters.Width > 0) && !(parameters.Height > 0))
            {
                double scale = Math.Min(1.0, (double)MaxImageEdge / Math.Max(view.ActiveViewport.Size.Width, view.ActiveViewport.Size.Height));
                size = new Size(Math.Max(1, (int)Math.Round(view.ActiveViewport.Size.Width * scale)),
                    Math.Max(1, (int)Math.Round(view.ActiveViewport.Size.Height * scale)));
            }
            RhinoObject[] annotated = parameters.AnnotateIds.Select(context.Require).ToArray();

            // 相机改动必须在 finally 里还原 —— 中途抛出也不能把用户的视图留在别处。
            // 存的是**投影本身**,不是几个参数:那是唯一能保证"还原成原样"的东西。
            global::Rhino.DocObjects.ViewportInfo restore = new global::Rhino.DocObjects.ViewportInfo(view.ActiveViewport);
            bool cameraMoved = false;
            Bitmap bitmap;
            using (var conduit = annotated.Length > 0 ? new ViewportAnnotationConduit(annotated) : null)
            {
                try
                {
                    if (parameters.ZoomExtents == true)
                    {
                        view.ActiveViewport.ZoomExtents();
                        cameraMoved = true;
                    }
                    else if (parameters.FitSelection == true && conduit != null && conduit.Bounds.IsValid)
                    {
                        view.ActiveViewport.ZoomBoundingBox(conduit.Bounds);
                        cameraMoved = true;
                    }
                    if (cameraMoved || conduit != null) view.Redraw();

                    // The size-only overload can render a named, inactive shaded view as
                    // wireframe. Bind the requested view's mode without activating it or
                    // changing persistent display settings (windows-test-host acceptance 2026-09-16).
                    var displayMode = view.ActiveViewport.DisplayMode
                        ?? throw new InvalidOperationException("The captured viewport has no display mode.");
                    bitmap = view.CaptureToBitmap(size, displayMode)
                        ?? throw new InvalidOperationException($"Capturing view '{view.ActiveViewport.Name}' failed.");
                }
                finally
                {
                    if (cameraMoved)
                    {
                        view.ActiveViewport.SetViewProjection(restore, updateTargetLocation: true);
                        view.Redraw();
                    }
                }
            }
            using (bitmap)
            {
            bool? blank = DetectBlank(bitmap);
            using var buffer = new MemoryStream();
            bitmap.Save(buffer, ImageFormat.Png);

            string encoded = Convert.ToBase64String(buffer.ToArray());
            if (encoded.Length > MaxImageBytes)
            {
                throw new InvalidOperationException(
                    $"The capture encodes to {encoded.Length} bytes, over the {MaxImageBytes} byte cap; ask for a smaller size.");
            }
            return new CaptureViewportResult
            {
                PngBase64 = encoded,
                Width = bitmap.Width,
                Height = bitmap.Height,
                ViewName = view.ActiveViewport.Name,
                AnnotatedCount = annotated.Length,
                CaptureValidity = PreviewBlankness.Validity(blank),
                DetectorVersion = PreviewBlankness.DetectorVersion,
                Note = blank == true
                    ? $"The captured view '{view.ActiveViewport.Name}' shows only background: nothing visible was drawn. This is an acquisition failure, not a design result; frame the geometry (prepare_viewport or FitSelection/ZoomExtents) and capture again before a visual review."
                    : null,
            };
            }
        }

        /// <summary>
        /// 与 GH 截图同一判定器(<see cref="PreviewBlankness"/>)。判定失败返回 null(unknown):
        /// 截图照常返回,只是有效性未知。
        /// </summary>
        static bool? DetectBlank(Bitmap bitmap)
        {
            try
            {
                var area = new Rectangle(0, 0, bitmap.Width, bitmap.Height);
                BitmapData data = bitmap.LockBits(area, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
                try
                {
                    var pixels = new byte[Math.Abs(data.Stride) * data.Height];
                    System.Runtime.InteropServices.Marshal.Copy(data.Scan0, pixels, 0, pixels.Length);
                    return PreviewBlankness.TryIsBlank(pixels, data.Width, data.Height, Math.Abs(data.Stride));
                }
                finally { bitmap.UnlockBits(data); }
            }
            catch (Exception)
            {
                return null;
            }
        }

        static int Clamp(int requested, int defaultEdge)
        {
            int value = requested > 0 ? requested : defaultEdge;
            return value > MaxImageEdge ? MaxImageEdge : value < 1 ? 1 : value;
        }
    }
}
