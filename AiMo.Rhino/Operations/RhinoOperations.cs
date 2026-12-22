// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using System.Threading;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// Rhino 侧 operation lane 的入口。目录只建一次,注册面即受理面 ——
    /// <c>describe_capabilities</c> 反射的就是这份注册,所以两者不可能对不上。
    /// </summary>
    static class RhinoOperations
    {
        static readonly object Gate = new object();
        static OperationHost<RhinoOperationContext> host;
        static OperationCatalog<RhinoOperationContext> catalog;

        /// <summary>
        /// 全部 Rhino 操作组。**新增一组只需在这里加一行** —— 忘了加,parity 报告会当场变红,
        /// 因为它比的是活体注册而不是某张手写清单。
        /// </summary>
        static OperationGroup<RhinoOperationContext>[] Groups() => new OperationGroup<RhinoOperationContext>[]
        {
            new DocumentObjectOperations(),
            new ObjectQueryOperations(),
            new SceneInvestigationOperations(),
            new DetailTransferOperations(),
            new AnalysisSelectionLayerOperations(),
            new DesignMeasurementOperations(),
            new AutomationHistoryViewportOperations(),
            new DisplayControlOperations(),
            new BooleanOperations(),
            new CurveGeometryOperations(),
            new DocumentLifecycleOperations(),
            new GrasshopperActivationOperations(),
            new RuntimeEnvironmentOperations(),
        };

        /// <summary>
        /// 本插件的算子目录。**与运行期 <see cref="Host"/> 分开**，因为两者的失败面不同：
        /// 建目录只是登记委托与反射 DTO schema，不碰 Rhino 运行期状态；
        /// 建 <see cref="Host"/> 还要造适配器，那是宿主相关的。
        ///
        /// 🔴 **分开的理由是一处真机缺陷**（2026-08-31 实测）：`CapabilityRegistry.Register` 原先写在
        /// <see cref="Host"/> 的惰性属性里，于是登记发生在**首次执行本插件的算子时**，而不是插件加载时。
        /// 实测：GH 插件已加载而 `describe_capabilities` 仍只报 44 条；跑一条 GH 算子后才变 76。
        /// 汇总点报的成了「**已被用过**的插件」，而它自己的文档写的是「已加载的插件」。
        ///
        /// 现在由加载钩子登记一个**惰性委托**（见 AiMoPlugin 的构造函数）：
        /// 登记本身廉价且不会失败，目录在首次被描述或执行时才真正构建 ——
        /// 既修好了时机，又没有把构建期的失败搬进插件加载期。
        /// </summary>
        public static OperationCatalog<RhinoOperationContext> Catalog
        {
            get
            {
                lock (Gate)
                {
                    if (catalog == null)
                    {
                        var built = new OperationCatalog<RhinoOperationContext>();
                        foreach (OperationGroup<RhinoOperationContext> group in Groups())
                        {
                            group.RegisterInto(built);
                        }
                        foreach (var descriptor in built.Describe().Operations) descriptor.TargetKind = "Rhino";
                        catalog = built;
                    }
                    return catalog;
                }
            }
        }

        /// <summary>把本插件的目录登记进进程内汇总点。**由加载钩子调用，不由首次执行触发。**</summary>
        public static void RegisterCapabilities() =>
            CapabilityRegistry.Register(AiMo.Common.Router.HostLaneNames.Rhino, () => Catalog.Describe());

        public static OperationHost<RhinoOperationContext> Host
        {
            get
            {
                lock (Gate)
                {
                    if (host == null)
                    {
                        OperationCatalog<RhinoOperationContext> built = Catalog;
                        host = new OperationHost<RhinoOperationContext>(built, new RhinoOperationHostAdapter(built));
                    }
                    return host;
                }
            }
        }

        public static ExecutionReport Execute(ExecutionRequest request, CancellationToken cancellationToken)
            => Host.Execute(request, cancellationToken);
    }
}
