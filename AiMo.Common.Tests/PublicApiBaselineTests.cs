// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using Xunit;
using AiMo.Common.Execution;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 公开 API 基线:共享契约层的公开类型面锁定为已知基线,任何意外增删都会证伪。
    ///
    /// **按类型面而不是按程序集记**。契约层正在被拆成多个程序集(M1),而拆分本身
    /// SHALL NOT 改变公开面 —— 若基线只从一个程序集枚举,拆走的那批类型会**静默消失**,
    /// 测试却仍然绿:它比对的是"这个程序集里有什么",而不是"这一层公开了什么"。
    /// 故这里聚合全部共享契约程序集,拆分因而成为一次可证伪的等价变换。
    ///
    /// (net48 目标已随 Rhino 6/7 支持一并放弃,现单目标 net8.0;DEC-1 将恢复双目标。)
    /// </summary>
    public class PublicApiBaselineTests
    {
        static readonly string[] ExpectedPublicTypes =
        {
            "AiMo.Common.Abstractions.IDebugPrinter",
            "AiMo.Common.Abstractions.IExecutor",
            "AiMo.Common.Capture.CaptureClipboard",
            "AiMo.Common.Capture.CaptureDiagnostics",
            "AiMo.Common.Capture.CaptureFrame",
            "AiMo.Common.Capture.CaptureFrameReply",
            "AiMo.Common.Capture.CaptureHotkeyAction",
            "AiMo.Common.Capture.CaptureHotkeyChoice",
            "AiMo.Common.Capture.CaptureLogEvent",
            "AiMo.Common.Capture.CaptureRecordBuilder",
            "AiMo.Common.Capture.CaptureSpool",
            "AiMo.Common.Capture.CaptureTransport",
            "AiMo.Common.Capture.HostCaptureText",
            "AiMo.Common.Capture.ScreenBox",
            "AiMo.Common.Capture.ScreenBoxes",
            "AiMo.Common.Capture.ScreenPoint",
            "AiMo.Common.Canvas.Endpoint",
            "AiMo.Common.Canvas.EndpointNormalizer",
            // host-integration 1.1–1.3: semantic anchor pure core.
            "AiMo.Common.Canvas.GhAnchorCandidate",
            "AiMo.Common.Canvas.GhAnchorDirection",
            "AiMo.Common.Canvas.GhAnchorFacts",
            "AiMo.Common.Canvas.GhAnchorNeighbor",
            "AiMo.Common.Canvas.GhAnchorResolution",
            "AiMo.Common.Canvas.GhAnchorStatus",
            "AiMo.Common.Canvas.GhAnchors",
            "AiMo.Common.Canvas.GhAssetDigest",
            "AiMo.Common.Canvas.GhAssetDigestExporter",
            "AiMo.Common.Canvas.GhAssetManifest",
            "AiMo.Common.Canvas.GhGroupFact",
            "AiMo.Common.Canvas.GhInterface",
            "AiMo.Common.Canvas.GhLibrary",
            "AiMo.Common.Canvas.GhPurpose",
            "AiMo.Common.Canvas.GhPurposeSource",
            "AiMo.Common.Canvas.GhUnit",
            "AiMo.Common.Canvas.GhUnitOrigin",
            "AiMo.Common.Canvas.GhUnitPartition",
            "AiMo.Common.Canvas.GhUnitPartitioner",
            "AiMo.Common.Canvas.InputPortSources",
            "AiMo.Common.Canvas.PortInfo",
            "AiMo.Common.Canvas.UnavailableFieldPath",
            "AiMo.Common.Canvas.Wire",
            "AiMo.Common.Canvas.WireBuilder",
            "AiMo.Common.Canvas.WireGraphOrdering",
            "AiMo.Common.Canvas.WireGraphPayloadBudget",
            "AiMo.Common.Canvas.WireGraphResult",
            "AiMo.Common.Canvas.WireGraphSource",
            "AiMo.Common.Canvas.WireObject",
            "AiMo.Common.Canvas.WireObjectKind",
            "AiMo.Common.Execution.CodePackageSourceFile",
            // Committed at 4a6e981 (observe_runtime_environment) without a baseline entry; synced with design-workflow 3.4.
            "AiMo.Common.Hosting.LoadedAssemblyIdentity",
            "AiMo.Common.Hosting.LoadedAssemblySnapshot",
            "AiMo.Common.Execution.CompilationPhase",
            "AiMo.Common.Execution.ControlSchema",
            "AiMo.Common.Execution.EffectSet",
            // aimo-continuation-integrity D4:代码执行窗口的副作用观测(宿主 Rhino 适配器 + Linux 单测共用)。
            "AiMo.Common.Execution.EffectAttributions",
            "AiMo.Common.Execution.EffectObservation",
            "AiMo.Common.Execution.ObservedEffectKinds",
            "AiMo.Common.Execution.DuplicateRunRegistrationException",
            "AiMo.Common.Execution.ExecutionCancellationReason",
            "AiMo.Common.Execution.ExecutionCancellationScope",
            "AiMo.Common.Execution.ExecutionKind",
            "AiMo.Common.Execution.ExecutionKindPolicy",
            "AiMo.Common.Execution.ExecutionReport",
            "AiMo.Common.Execution.ExecutionRequest",
            "AiMo.Common.Execution.ExecutionStateMachine",
            "AiMo.Common.Execution.ExecutionStatus",
            // host-followups 1.3 / design §1.1: shared pre-dispatch GH routing diagnostic.
            "AiMo.Common.Execution.GhLaneDiagnostic",
            "AiMo.Common.Execution.GroundingLimits",
            "AiMo.Common.Execution.GroundingMode",
            "AiMo.Common.Execution.GroundingSummary",
            // M4：宿主运行时代次。上到公开面是因为它是**线上契约** ——
            // 宿主经握手上报，编译方据它决定用谁的核心 BCL 引用集。
            "AiMo.Common.Execution.HostRuntimeFlavor",
            "AiMo.Common.Execution.HostExecutionBoundary",
            "AiMo.Common.Execution.InputQuestion",
            "AiMo.Common.Execution.InputRequest",
            "AiMo.Common.Execution.InputResponses",
            "AiMo.Common.Execution.RequestShapePolicy",
            "AiMo.Common.Execution.RunCancellationRegistry",
            "AiMo.Common.Execution.RunTerminationFence",
            "AiMo.Common.Execution.ScheduledWorkTicket",
            "AiMo.Common.Execution.TargetKey",
            "AiMo.Common.Execution.TargetLease",
            "AiMo.Common.Execution.TargetLeaseRegistry",
            "AiMo.Common.Execution.RunStateTracker",
            "AiMo.Common.Execution.SkillErrorCodes",
            "AiMo.Common.Execution.SkillRunHandle",
            "AiMo.Common.Execution.SkillRunRequest",
            "AiMo.Common.Execution.Timings",
            "AiMo.Common.Execution.UndoInfo",
            "AiMo.Common.Execution.UndoPolicies",
            "AiMo.Common.Grasshopper.GhParameterDescriptor",
            "AiMo.Common.Grasshopper.GhScriptPackage",
            "AiMo.Common.Grasshopper.GhScriptPackageIO",

            // 2026-08-30：AiMoBridge 工程删除，两个纯 BCL 工具类并入契约层（tasks 3.5）。
            // 这两条是**有意的公开面增长**，不是等价变换 —— 类型换了程序集就必须在此登记。
            "AiMo.Common.LauncherUserMutexNames",
            "AiMo.Common.Localization.InterfaceLanguage",
            "AiMo.Common.Localization.InterfaceLanguageResolver",
            "AiMo.Common.Localization.LauncherSettings",
            "AiMo.Common.Localization.LauncherText",
            "AiMo.Common.Naming.ComponentDisplayLabelHelper",
            "AiMo.Common.Paths.PathManager",

            // 2026-09-02：分发布局知识从 AiMo.Core 迁到这里（change aimo-editor-path-and-gh-discovery 的 6.2）。
            // **有意的公开面增长**：需要它的第三方是 AiMo.Editor，而编辑器不引用 AiMo.Core ——
            // 三个调用方（两个宿主找编辑器、编辑器找插件）唯一的公共祖先就是契约层。
            "AiMo.Common.Paths.DeploymentLayout",

            "AiMo.Common.Operations.CapabilityCatalog",
            "AiMo.Common.Operations.CapabilityRegistry",
            "AiMo.Common.Operations.CaptureReadRequests",
            "AiMo.Common.Operations.ColorRgba",
            "AiMo.Common.Operations.CommonOperationDtos",
            "AiMo.Common.Operations.ComponentPortRef",
            "AiMo.Common.Operations.DetailTransferQuality",
            "AiMo.Common.Operations.DetailTransferQuality+Topology",
            "AiMo.Common.Operations.DocumentLifecyclePolicy",
            "AiMo.Common.Operations.GraphEdge",
            "AiMo.Common.Operations.IOperationHostAdapter`1",
            "AiMo.Common.Operations.IOperationUndoScope",
            "AiMo.Common.Operations.IValidatableParameters",
            "AiMo.Common.Operations.NativeSnapshotFile",
            "AiMo.Common.Operations.NativeSnapshotFile+Receipt",
            "AiMo.Common.Operations.OperationBinding",
            "AiMo.Common.Operations.OperationBindingException",
            "AiMo.Common.Operations.OperationCatalog`1",
            "AiMo.Common.Operations.ObjectAttributesPatch",
            "AiMo.Common.Operations.ObjectUserStringsEdit",
            "AiMo.Common.Operations.ObjectUserStringsPrevious",
            "AiMo.Common.Operations.SetObjectUserStringsParameters",
            "AiMo.Common.Operations.SetObjectUserStringsResult",
            "AiMo.Common.Operations.OperationDescriptor",
            "AiMo.Common.Operations.OperationGroup`1",
            "AiMo.Common.Operations.OperationHost`1",
            "AiMo.Common.Operations.OperationLookupException",
            "AiMo.Common.Operations.OperationMutability",
            "AiMo.Common.Operations.OperationSchema",
            "AiMo.Common.Operations.PreviewBlankness",
            "AiMo.Common.Operations.PageRequest",
            "AiMo.Common.Operations.Point3",
            "AiMo.Common.Operations.PreparedOperation`1",
            "AiMo.Common.Operations.TargetScopeSelector",
            "AiMo.Common.Operations.ToleranceOverride",
            // 第一跳线上契约。它们**只**属于 router 与它的客户端:
            // AiMo.Router.Core 不得引用其中任何一个(守卫 RouterCore_DoesNotReferenceTransport 读 IL 验这一条)。
            "AiMo.Common.Router.HostDocumentDescriptor",
            "AiMo.Common.Router.HostDocumentSolverState",
            "AiMo.Common.Router.HostInstanceDescriptor",
            "AiMo.Common.Router.HostInstanceReport",
            "AiMo.Common.Router.HostInstanceState",
            // 发现面（本 change）：lane 的可观测状态。它们是**线上契约** ——
            // Status 自述带着它们回来，harness 据此区分「算子不存在」与「插件没加载」。
            "AiMo.Common.Router.HostLaneDescriptor",
            "AiMo.Common.Router.HostLaneNames",
            "AiMo.Common.Router.HostLaneState",
            "AiMo.Common.Router.HostLanes",
            "AiMo.Common.Router.RouterComposeRequest",
            "AiMo.Common.Router.RouterComposerResult",
            "AiMo.Common.Router.RouterControlPipeProtocol",
            // host-integration 12.1: DescribeLane payload.
            "AiMo.Common.Router.RouterDescribeLaneRequest",
            "AiMo.Common.Router.RouterExecuteRequest",
            "AiMo.Common.Router.RouterLaunchDecision",
            "AiMo.Common.Router.RouterLaunchFailure",
            "AiMo.Common.Router.RouterLaunchObservations",
            "AiMo.Common.Router.RouterLaunchReducer",
            "AiMo.Common.Router.RouterLaunchState",
            "AiMo.Common.Router.RouterLaunchVerdict",
            "AiMo.Common.Router.RouterRequestFrame",
            "AiMo.Common.Router.RouterResponseFrame",
            "AiMo.Common.Router.RouterResponseKind",
            "AiMo.Common.Router.RouterRunSnapshot",
            // Sequence 动词的线上三件套(本轮新增)。它们与 RouterCompose* 平级:
            // 契约在共享层、运行时在 AiMo.Router.Core —— 客户端只需要这一层。
            "AiMo.Common.Router.RouterSequenceRequest",
            "AiMo.Common.Router.RouterSequenceResult",
            "AiMo.Common.Router.RouterSequenceStep",
            "AiMo.Common.Router.RouterStartSpec",
            "AiMo.Common.Router.RouterStatus",
            "AiMo.Common.Session.ControlSessionId",
            // IBindingSettings 随两个 PersistentBindingSettings 适配器一并删除(4.16):
            // 绑定改为进程内，存储不再需要一个能脱离 Rhino 验证的注入 seam。
            "AiMo.Common.Session.SessionBinding",
            "AiMo.Common.Session.SessionBindingEviction",
            "AiMo.Common.Session.SessionBindingLookup",
            "AiMo.Common.Session.SessionBindingStore",
            "AiMo.Common.Session.TargetRef",
            "AiMo.Common.Targeting.GrasshopperControllerCandidate",
            "AiMo.Common.Targeting.DocumentAssociationStore",
            "AiMo.Common.Targeting.DocumentAssociationStore+Association",
            "AiMo.Common.Targeting.GrasshopperDocumentCandidate",
            "AiMo.Common.Targeting.GrasshopperTargetSelection",
            "AiMo.Common.Targeting.GrasshopperTargetSelector",
            "AiMo.Common.Targeting.RhinoDocumentIdentityMap",
            "AiMo.Common.Targeting.SkillRunTargetInfo",
            "AiMo.Common.ShortId",
            "AiMo.Common.Targeting.SkillRunTargetSelector",
            "AiMo.Common.Targeting.TargetHandle",
            "AiMo.Common.Targeting.TargetHandlePolicy",
            "AiMo.Common.Targeting.TargetKind",
            "AiMo.Common.Targeting.TargetScope",
            "AiMo.Common.Threading.IUiDispatcher",
            "AiMo.Common.Threading.UiDispatcher",
            "AiMo.Common.Targeting.SessionTargetPolicy",
            "AiMo.Common.Transport.CurrentUserPipeSecurity",
            "AiMo.Common.Transport.ControlJson",
            "AiMo.Common.Transport.ControlListenerPool",
            "AiMo.Common.Transport.ControlPipeNames",
            "AiMo.Common.Transport.ControlPipeProtocol",
            "AiMo.Common.Transport.ListenerReplacement",
            "AiMo.Common.Transport.ControlRequestFrame",
            "AiMo.Common.Transport.ControlResponseFrame",
            "AiMo.Common.Transport.ControlTarget",
            "AiMo.Common.Transport.HostEndpoint",
            "AiMo.Common.Transport.HostInstanceIdentity",
            "AiMo.Common.Transport.ExecutionPipeMessage",
            "AiMo.Common.Transport.ExecutionPipeMessageKind",
            "AiMo.Common.Transport.ExecutionPipeProtocol",
            "AiMo.Common.Transport.PipeFraming",
            // `a5f389d`(recover GH creation and preview workflows) 加了这个公共类型却没同步基线，
            // 于是本测试自那次提交起一直红。**这与世代外露无关** —— 本基线只比公共**类型**，
            // 不比成员，`HostDocumentDescriptor.TargetGeneration` 不会出现在这里。
            "AiMo.Host.Runtime.GhRuntimeIdentityPolicy",
            "AiMo.Host.Runtime.GhParameterReferencePolicy",
            "AiMo.Host.Runtime.GhPreviewPolicy",
            "AiMo.Common.Operations.OperationRefusalException",
            "AiMo.Common.Session.GhProcessPhase",
            "AiMo.Common.Session.GhSolverStateClassifier",
            "AiMo.Common.Canvas.ComponentPlacement",
        };

        [Fact]
        public void PublicTypeSurfaceMatchesBaseline()
        {
            // **清单手工维护，不做自动发现**：拆出一个新程序集时忘记加进来，本测试会当场变红 ——
            // 那正是想要的。按命名约定自动发现则会把「某个程序集整体消失」静默接受。
            System.Reflection.Assembly[] contractAssemblies =
            {
                typeof(ExecutionReport).Assembly,
                typeof(AiMo.Common.Canvas.WireGraphResult).Assembly,
                typeof(AiMo.Common.Operations.OperationHost<>).Assembly,
                typeof(AiMo.Common.Session.SessionBindingStore).Assembly,
            };

            string[] actual = contractAssemblies
                .Distinct()
                .SelectMany(assembly => assembly.GetExportedTypes())
                .Select(t => t.FullName!)
                .OrderBy(name => name, StringComparer.Ordinal)
                .ToArray();

            string[] expected = ExpectedPublicTypes
                .OrderBy(name => name, StringComparer.Ordinal)
                .ToArray();

            Assert.Equal(expected, actual);
        }

        /// <summary>
        /// 成员级守卫(deferred-defect-sweep 11.1):上面的类型基线只锁类型名,锁不住成员 ——
        /// <c>HostEndpoint</c> 曾被从 positional record struct 手写重塑,丢了 <c>init</c> 属性、
        /// <c>Deconstruct</c> 与构造器参数名,而没有任何守卫看得见。这里锁住它的 positional 公开形状。
        /// </summary>
        [Fact]
        public void HostEndpointKeepsItsPositionalPublicShape()
        {
            Type type = typeof(AiMo.Common.Transport.HostEndpoint);
            Type target = typeof(AiMo.Common.Transport.ControlTarget);

            var ctor = type.GetConstructor(new[] { target, typeof(Guid) });
            Assert.NotNull(ctor);
            Assert.Equal(new[] { "Target", "HostInstanceId" }, ctor!.GetParameters().Select(p => p.Name));

            var deconstruct = type.GetMethod("Deconstruct", new[] { target.MakeByRefType(), typeof(Guid).MakeByRefType() });
            Assert.NotNull(deconstruct);
            Assert.All(deconstruct!.GetParameters(), p => Assert.True(p.IsOut));
            Assert.Equal(new[] { "Target", "HostInstanceId" }, deconstruct.GetParameters().Select(p => p.Name));

            foreach (string name in new[] { "Target", "HostInstanceId" })
            {
                var setter = type.GetProperty(name)!.SetMethod;
                Assert.NotNull(setter);
                Assert.True(setter!.IsPublic, $"{name} should keep its public init accessor");
                Assert.Contains(
                    setter.ReturnParameter.GetRequiredCustomModifiers(),
                    m => m.FullName == "System.Runtime.CompilerServices.IsExternalInit");
            }

            string[] declared = type
                .GetMembers(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance
                    | System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.DeclaredOnly)
                .Select(m => m.MemberType + " " + m.ToString())
                .OrderBy(x => x, StringComparer.Ordinal)
                .ToArray();
            // 按行拼成一段比较:失败时整份成员清单都在消息里,而不是被截断的集合预览。
            Assert.Equal(
                string.Join("\n", HostEndpointMembers.OrderBy(x => x, StringComparer.Ordinal)),
                string.Join("\n", declared));
        }

        static readonly string[] HostEndpointMembers =
        {
            "Constructor Void .ctor(AiMo.Common.Transport.ControlTarget, System.Guid)",
            "Method AiMo.Common.Transport.ControlTarget get_Target()",
            "Method AiMo.Common.Transport.HostEndpoint ForCurrentProcess(AiMo.Common.Transport.ControlTarget)",
            "Method AiMo.Common.Transport.HostEndpoint FromShort(AiMo.Common.Transport.ControlTarget, System.String)",
            "Method Boolean Equals(AiMo.Common.Transport.HostEndpoint)",
            "Method Boolean Equals(System.Object)",
            "Method Boolean get_IsEmpty()",
            "Method Boolean op_Equality(AiMo.Common.Transport.HostEndpoint, AiMo.Common.Transport.HostEndpoint)",
            "Method Boolean op_Inequality(AiMo.Common.Transport.HostEndpoint, AiMo.Common.Transport.HostEndpoint)",
            "Method Int32 GetHashCode()",
            "Method System.Guid get_HostInstanceId()",
            "Method System.String PipeNameForCurrentUser()",
            "Method System.String ToString()",
            "Method System.String get_HostInstanceShort()",
            "Method Void Deconstruct(AiMo.Common.Transport.ControlTarget ByRef, System.Guid ByRef)",
            "Method Void set_HostInstanceId(System.Guid)",
            "Method Void set_Target(AiMo.Common.Transport.ControlTarget)",
            "Property AiMo.Common.Transport.ControlTarget Target",
            "Property Boolean IsEmpty",
            "Property System.Guid HostInstanceId",
            "Property System.String HostInstanceShort",
        };

        [Fact]
        public void HostEndpointWithExpressionDoesNotKeepAStaleHandleShort()
        {
            var fromHandle = AiMo.Common.Transport.HostEndpoint.FromShort(AiMo.Common.Transport.ControlTarget.Rhino, "abcd1234");
            Assert.Equal(Guid.Empty, fromHandle.HostInstanceId);
            Assert.Equal("abcd1234", fromHandle.HostInstanceShort);

            Guid full = Guid.Parse("0123abcd-0000-0000-0000-000000000000");
            var rebound = fromHandle with { HostInstanceId = full };
            Assert.Equal("0123abcd", rebound.HostInstanceShort);

            var (kind, id) = new AiMo.Common.Transport.HostEndpoint(AiMo.Common.Transport.ControlTarget.Grasshopper, full);
            Assert.Equal(AiMo.Common.Transport.ControlTarget.Grasshopper, kind);
            Assert.Equal(full, id);
            Assert.True(default(AiMo.Common.Transport.HostEndpoint).IsEmpty);
        }

        [Fact]
        public void ExecutorContractHasSingleExecuteAsyncMethod()
        {
            var methods = typeof(AiMo.Common.Abstractions.IExecutor).GetMethods();
            Assert.Single(methods);
            Assert.Equal("ExecuteAsync", methods[0].Name);
        }
    }
}
