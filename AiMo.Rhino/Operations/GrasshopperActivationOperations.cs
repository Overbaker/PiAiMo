// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using Rhino;
using System;
using System.Reflection;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// 从 Rhino 侧唤起 Grasshopper(1 条)。
    ///
    /// **为什么不是 <c>run_command</c>**:`Grasshopper` 命令的全部作用就是开一个窗口,
    /// 它没有也不可能有「全脚本化、无对话」的变体 —— 不带横杠会被 `run_command` 的守卫当场拒绝,
    /// 带横杠则 Rhino 不认、`RunScript` 挂在命令提示上把整个 UI 线程连同后续所有 run 一起卡死
    /// (2026-08-06 han 真机实测 180 秒不返回)。正确入口不是命令,是插件对象上的方法。
    ///
    /// **全程反射,不引 Grasshopper.dll**:引了它,Rhino 插件在没装 GH 的宿主上会装载失败。
    /// </summary>
    sealed class GrasshopperActivationOperations : OperationGroup<RhinoOperationContext>
    {
        /// <summary>
        /// <c>Host</c> scope: it touches no document. Until host-integration 9.6 (2026-09-25) it had to be
        /// registered <c>RhinoDocument</c>-scoped because <see cref="RhinoOperationHostAdapter.TryResolveTarget"/>
        /// refused every request without a Rhino document; the adapter now dispatches by the operation's scope and
        /// resolves no document for Host, so Grasshopper can be loaded with no Rhino document open.
        /// The scope change changed its dispatch fingerprint, hence <c>load_grasshopper@1.1.0</c> (H1).
        /// </summary>
        protected override TargetScopeSelector Scope => TargetScopeSelector.Host;

        const string GrasshopperAssemblyName = "Grasshopper";

        public sealed class NoParameters
        {
        }

        public sealed class LoadGrasshopperResult
        {
            /// <summary>调用**之前** Grasshopper 就已加载。此时 <c>LoadEditor</c> 是 0 ms 空操作。</summary>
            public bool AlreadyLoaded { get; set; }

            /// <summary>
            /// GH lane 现在可受理。判据是 <c>AiMo.Grasshopper</c> 程序集已装载
            /// —— 它的 <c>GH_AssemblyPriority.PriorityLoad</c> 就是登记 GH 目录的地方。
            /// 实测这一步与 <c>LoadEditor</c> 同步完成,不需要调用方轮询。
            ///
            /// ⚠ 它只管**算子** lane 那 32 条。代码 lane(<c>GhComponent</c> scope)还要
            /// <see cref="EditorVisible"/>,理由见那一条。
            /// </summary>
            public bool LaneReady { get; set; }

            /// <summary>
            /// 编辑器窗口可见。**这不是给人看的,是代码 lane 的硬前提** ——
            /// GH 的解算泵由可见编辑器驱动,窗口不可见时文档永远不解算,于是:
            /// ①一份从未解算过的文档停在 <c>PreProcess</c>,而 <c>SessionHost</c> 的空闲判据
            ///   只认 <c>PostProcess</c>/<c>Aborted</c>,把它当成「正在解算」去排队 ⇒ <c>TargetAiMoGHBusy</c>;
            /// ②即便越过①,AiMo 组件的脚本跑在 <c>SolveInstance</c> 里,没有解算就永远跑不完
            ///   ⇒ <c>ExecutionTimedOut</c>。
            /// 两道坎同一个根因,真机逐条验过(2026-08-31)。
            /// </summary>
            public bool EditorVisible { get; set; }

            /// <summary>
            /// 调用返回那一刻的画布数。**本操作保证它 >= 1** ——
            /// 零画布时当场补一份,冷热路径一视同仁。
            ///
            /// 这里曾写着「冷路径上它是 0 而这不是错误,让出 UI 线程后 GH 自己会建」。
            /// 2026-09-04 windows-test-host 实测推翻:冷启动返回 0 之后隔着数秒再问仍是 0。
            /// 当初那次「让出后再查为 1」看到的多半是 <c>DocumentControllerBootstrapper</c>
            /// 在 idle tick 上建的那份(它顺带还插了一个状态电池),不是 GH 自建的 ——
            /// 那个类 2026-09-03 已随状态电池退役一起删除。
            /// </summary>
            public int CanvasCount { get; set; }

            /// <summary>
            /// 本次是否补建了画布。零画布时为真,与调用前 GH 是否已加载无关,见 <see cref="Load"/>。
            /// 补出来的画布是**活的**(已接管空画布并开解算),拿到就能派活。
            /// </summary>
            public bool CanvasCreated { get; set; }

            /// <summary>
            /// **本次调用之后新可用的算子名。** 这不是锦上添花,是发现面唯一的出口。
            ///
            /// `describe_capabilities` 只注册在 Rhino 目录里(`RhinoDocument` scope),
            /// 在 GH 会话上调它必然 `OperationNotFound`(`CapabilityRegistry.cs:13` 记的实测)。
            /// 调用方通常在加载 GH **之前**描述过一次能力(那时零个 `gh_*`),加载后若按
            /// `target=Grasshopper` 再问一次就会失败 —— 于是它从此看不到那 32 条,
            /// 而 skill 文档又规定「发现是唯一事实来源」,它的正确行为恰好把自己锁死在旧清单上。
            ///
            /// 2026-09-01 windows-test-host 真机会话即如此:agent 全程没调过一条建图算子
            /// (`gh_add_component` / `gh_connect_components` / `gh_build_graph` 它不知道存在),
            /// 只好把 GH 当成 C# 执行器 —— 画布上一个组件、零根连线。
            ///
            /// 所以把新增能力**直接送到调用方手里**,而不是提示它「再去 describe 一次」。
            ///
            /// 形状是 <c>name@version</c> 键而不是裸名字:目录按 (name, version) 精确注册,
            /// 只给名字的话「新增了同名新版本」会被判成「什么都没变」。
            /// 这里**不带 schema** —— 32 条的完整 schema 会把回包顶到链路的截断阈值上;
            /// 调用方拿到确切的键之后,仍可经 Rhino lane 的 `describe_capabilities` 取 schema。
            /// </summary>
            public string[] NewOperationKeys { get; set; } = Array.Empty<string>();

            /// <summary>加载后的目录指纹。调用方可拿它与自己手上那份比对,判断清单是否已过期。</summary>
            public string CatalogHash { get; set; } = "";

            /// <summary>
            /// 发现面本身出错时的原因。空 = 上面两格可信。
            ///
            /// **不能让发现失败长得像「没有新算子」** —— 那恰好就是本操作要消灭的那个形状:
            /// 一份看起来正常、实则把已加载的能力藏起来的回答。provider 构建失败、
            /// 或两个插件对同一条操作给出不同 schema(<c>DescribeAll</c> 会抛),都会落到这里。
            /// </summary>
            public string DiscoveryError { get; set; } = "";
        }

        protected override void Register()
        {
            // ReadOnly 不是「没有副作用」的意思 —— 它**改变宿主状态**(装载插件、开编辑器窗口)。
            // 标 ReadOnly 是因为 Mutability 在分派层只闸两件事:两次 SnapshotObjectIds 与 BeginUndo
            // (OperationHost.cs:147,154)。本操作不建不删任何 Rhino 对象,两次快照是纯浪费,
            // 而「撤销一次插件加载」没有意义。宿主状态这件事写在结果与本注释里,不靠 Mutability 传达。
            Add<NoParameters, LoadGrasshopperResult>(
                "load_grasshopper", "1.1.0", OperationMutability.ReadOnly, Load);
        }

        // —— 实现 ——

        static LoadGrasshopperResult Load(RhinoOperationContext context, NoParameters parameters)
        {
            // 这一格必须在 LoadEditor **之前**取:它是「该不该补画布」的唯一判别式。
            bool alreadyLoaded = GrasshopperAssembly() != null;

            // 同样必须在加载前取。用差集而不是「GH 目录的全集」:幂等路径(已加载)天然得到空数组,
            // 不必再写一个分支去决定返回什么 —— 那个分支会和 AlreadyLoaded 构成两处要同步的判断。
            string[] operationsBefore = DescribeOperationKeys();

            object plugin = RhinoApp.GetPlugInObject(GrasshopperAssemblyName);
            if (plugin == null)
            {
                throw new InvalidOperationException(
                    "Grasshopper is not installed in this Rhino, so its operations cannot be made available.");
            }

            // 按空签名取重载,不按名字取 —— 按名字取会在有重载时挑错一个,
            // 而错误只在 Invoke 时以 TargetInvocationException 冒出来,读起来像「这条路不可行」。
            MethodInfo loadEditor = plugin.GetType().GetMethod("LoadEditor", Type.EmptyTypes);
            if (loadEditor == null)
            {
                throw new InvalidOperationException(
                    "This Grasshopper build exposes no parameterless LoadEditor(); cannot bring up the editor.");
            }
            loadEditor.Invoke(plugin, null);

            var result = new LoadGrasshopperResult
            {
                AlreadyLoaded = alreadyLoaded,
                LaneReady = IsAssemblyLoaded("AiMo.Grasshopper"),
                // LoadEditor() 只把编辑器**建出来**,不保证它可见 —— 真机实测 Visible=False。
                // 而不可见就没有解算泵,代码 lane 整条走不通。见 EditorVisible 的注释。
                EditorVisible = EnsureEditorVisible(),
            };

            object server = DocumentServer();
            result.CanvasCount = server == null ? 0 : DocumentCount(server);

            // 画布数为 0 就补一份,**不分冷热路径**。
            // 这里曾只在热路径补,理由是「冷路径 GH 自己排了一个建默认空画布的动作,再补就是两份」。
            // 2026-09-04 windows-test-host 实测推翻了它:冷启动调用返回 CanvasCount 0 之后,隔着数秒再问仍是 0 ——
            // GH 8.31 不自建。留着那个分支,冷启动后 GhDocument scope 的算子一律报 TargetDocumentNotFound,
            // 调用方必须莫名其妙地再调一次本操作才拿得到画布。
            if (server != null && result.CanvasCount == 0)
            {
                result.CanvasCreated = TryAddCanvas(server);
                result.CanvasCount = DocumentCount(server);
            }

            FillNewOperations(result, operationsBefore);
            return result;
        }

        /// <summary>
        /// 填上加载后新可用的算子键与目录指纹。
        ///
        /// 不让异常打断整次加载 —— 插件确实已经装上了,把它报成失败是不诚实的。
        /// 但**也不静默**:失败原因写进 <see cref="LoadGrasshopperResult.DiscoveryError"/>。
        /// 空数组 + 空错误 = 真的没有新算子;空数组 + 有错误 = 发现面坏了,别把它当成前者。
        /// 这个区分就是本操作存在的理由:一份「看起来正常、实则藏起了已加载能力」的回答,
        /// 正是要修的那个缺陷本身。
        /// </summary>
        static void FillNewOperations(LoadGrasshopperResult result, string[] before)
        {
            try
            {
                // 取**一份**快照,差集与指纹都从它上面来 —— 同源性由「同一个对象」保证,
                // 而不是靠两次调用之间没人动过注册面。
                CapabilityCatalog catalog = CapabilityRegistry.DescribeAll();
                result.NewOperationKeys = catalog.NewKeysSince(before);
                result.CatalogHash = catalog.CatalogHash;
            }
            catch (Exception ex)
            {
                result.NewOperationKeys = Array.Empty<string>();
                result.CatalogHash = "";
                result.DiscoveryError = ex.Message;
            }
        }

        /// <summary>
        /// 加载前已登记的算子键。取不到时返回空 —— 差集于是退化成「全部都算新的」,
        /// 宁可多报也不漏报:漏报会让调用方以为没有新能力,而那正是要消灭的形状。
        /// 真正的失败原因由 <see cref="FillNewOperations"/> 那次调用报出来。
        /// </summary>
        static string[] DescribeOperationKeys()
        {
            try
            {
                return CapabilityRegistry.OperationKeys();
            }
            catch (Exception)
            {
                return Array.Empty<string>();
            }
        }

        // —— 反射辅助 ——

        static Assembly GrasshopperAssembly() => FindAssembly(GrasshopperAssemblyName);

        static bool IsAssemblyLoaded(string simpleName) => FindAssembly(simpleName) != null;

        static Assembly FindAssembly(string simpleName)
        {
            Assembly[] loaded = AppDomain.CurrentDomain.GetAssemblies();
            for (int i = 0; i < loaded.Length; i++)
            {
                if (loaded[i].GetName().Name == simpleName)
                {
                    return loaded[i];
                }
            }
            return null;
        }

        /// <summary>
        /// 只把**隐藏**的编辑器显示出来。已经可见就什么都不做 —— 用户把窗口最小化了
        /// <c>Visible</c> 仍为 true,不该被这里抢回前台。
        /// </summary>
        static bool EnsureEditorVisible()
        {
            Type instances = GrasshopperAssembly()?.GetType("Grasshopper.Instances");
            object editor = instances
                ?.GetProperty("DocumentEditor", BindingFlags.Public | BindingFlags.Static)
                ?.GetValue(null, null);
            if (editor == null)
            {
                return false;
            }

            PropertyInfo visible = editor.GetType().GetProperty("Visible");
            if (visible == null)
            {
                return false;
            }
            if ((bool)visible.GetValue(editor, null))
            {
                return true;
            }

            // 空签名取重载:Form 上还有 Show(IWin32Window),按名字取会挑错。
            editor.GetType().GetMethod("Show", Type.EmptyTypes)?.Invoke(editor, null);
            return (bool)visible.GetValue(editor, null);
        }

        static object DocumentServer()
        {
            Type instances = GrasshopperAssembly()?.GetType("Grasshopper.Instances");
            PropertyInfo property = instances?.GetProperty(
                "DocumentServer", BindingFlags.Public | BindingFlags.Static);
            return property?.GetValue(null, null);
        }

        static int DocumentCount(object server)
        {
            PropertyInfo count = server.GetType().GetProperty("DocumentCount");
            return count == null ? 0 : (int)count.GetValue(server, null);
        }

        /// <summary>
        /// 只 <c>AddDocument</c>,**不落盘**、不设 <c>FilePath</c>:
        /// 静默往人的磁盘写一个文件不是本操作该有的副作用。
        /// 加进去之后必须再 <see cref="ActivateDocument"/> —— 见那里的注释。
        /// </summary>
        static bool TryAddCanvas(object server)
        {
            Type documentType = GrasshopperAssembly()?.GetType("Grasshopper.Kernel.GH_Document");
            if (documentType == null)
            {
                return false;
            }

            // AddDocument 有三个重载,其一是 AddDocument(GH_Document, out bool)。
            // 必须按参数表筛,理由同 LoadEditor 那处。
            MethodInfo add = null;
            MethodInfo[] methods = server.GetType().GetMethods();
            for (int i = 0; i < methods.Length; i++)
            {
                if (methods[i].Name != "AddDocument")
                {
                    continue;
                }
                ParameterInfo[] parameters = methods[i].GetParameters();
                if (parameters.Length == 1 && parameters[0].ParameterType == documentType)
                {
                    add = methods[i];
                    break;
                }
            }
            if (add == null)
            {
                return false;
            }

            object document = Activator.CreateInstance(documentType);
            add.Invoke(server, new[] { document });
            ActivateDocument(document);
            return true;
        }

        /// <summary>
        /// <c>AddDocument</c> 只登记,不开解算:文档的 <c>Enabled</c> 保持 false,画布也不指向它。
        /// 这样的文档上组件的 <c>SolveInstance</c> 永不触发,而 <c>SolutionEnd</c> **照常触发** ——
        /// 于是代码 lane 把一个文档级开关问题报成「组件没参与这次解算」(2026-09-04 windows-test-host 实测)。
        ///
        /// 只在画布空着时接管它:画布上已有别人的文档时抢过来会把那份禁掉,
        /// 那是在改用户正在看的东西。先接管再开解算 —— <c>GH_Canvas.Document</c> 的 setter
        /// 会动新旧两份文档的 Enabled,顺序反了会把刚设好的值盖掉。
        ///
        /// GH 侧同一件事由 <c>AiMo.Grasshopper.Operations.GhDocumentActivation</c> 做;
        /// 这里不能复用它 —— 本工程不引 Grasshopper,整条路径都是反射。
        /// </summary>
        static void ActivateDocument(object document)
        {
            Type instances = GrasshopperAssembly()?.GetType("Grasshopper.Instances");
            object canvas = instances
                ?.GetProperty("ActiveCanvas", BindingFlags.Public | BindingFlags.Static)
                ?.GetValue(null, null);
            PropertyInfo canvasDocument = canvas?.GetType().GetProperty("Document");
            if (canvasDocument != null && canvasDocument.GetValue(canvas, null) == null)
            {
                canvasDocument.SetValue(canvas, document, null);
            }

            document.GetType().GetProperty("Enabled")?.SetValue(document, true, null);
        }
    }
}
