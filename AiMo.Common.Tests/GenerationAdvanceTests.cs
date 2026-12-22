// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using CsCheck;
using Newtonsoft.Json.Linq;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 世代推进的判据。
    ///
    /// 修复前咽喉点只看 <c>EffectSet</c>,而它比的是**对象 id 集合**,所以纯属性 / UserString /
    /// 图层属性修改的世代恒不推进 —— 两个 run 拿同一个 <c>expectedGeneration</c> 先后写同一批属性,
    /// 后者静默覆盖前者,双方都收到成功。这组用例把三种情形分别钉死:
    /// 有 id 增删要推进、只有原地变更也要推进、两者都没有则不许推进。
    /// </summary>
    public class GenerationAdvanceTests
    {
        sealed class Ctx
        {
            public List<Guid> Objects { get; } = new List<Guid>();
            public long Generation = 1;
        }

        sealed class NoParams
        {
        }

        sealed class Done
        {
            public bool Ok { get; set; } = true;
        }

        sealed class Adapter : IOperationHostAdapter<Ctx>
        {
            readonly Ctx context;
            public Adapter(Ctx context) => this.context = context;

            public bool InPlaceChanges;
            public int BeginInPlaceCalls;
            public int AdvanceCalls;

            public void InvokeOnHostThread(Action action) => action();

            public bool TryResolveTarget(
                ExecutionRequest request, CancellationToken cancellationToken,
                out Ctx ctx, out string errorCode, out string detail)
            {
                ctx = context;
                errorCode = "";
                detail = "";
                return true;
            }

            public IReadOnlyCollection<Guid> SnapshotObjectIds(Ctx ctx) => ctx.Objects.ToList();

            public IOperationUndoScope? BeginUndo(Ctx ctx, Guid runId, string label) => null;

            public GroundingSummary? CaptureGrounding(Ctx ctx, GroundingMode mode, EffectSet? effects) => null;

            public long CurrentGeneration(Ctx ctx) => ctx.Generation;

            public void AdvanceGeneration(Ctx ctx)
            {
                AdvanceCalls++;
                ctx.Generation++;
            }

            public void BeginInPlaceTracking(Ctx ctx) => BeginInPlaceCalls++;

            public bool HasInPlaceChanges(Ctx ctx) => InPlaceChanges;
        }

        static (OperationHost<Ctx> Host, Adapter Adapter, Ctx Context) Build(
            OperationMutability mutability, Action<Ctx> body)
        {
            var catalog = new OperationCatalog<Ctx>();
            catalog.Register<NoParams, Done>("act", "1.0.0",
                TargetScopeSelector.RhinoDocument, mutability,
                (ctx, _) => { body(ctx); return new Done(); });

            var context = new Ctx();
            var adapter = new Adapter(context);
            return (new OperationHost<Ctx>(catalog, adapter), adapter, context);
        }

        static ExecutionRequest Request(long expectedGeneration) => new ExecutionRequest
        {
            RunId = Guid.NewGuid(),
            Kind = ExecutionKind.Operation,
            Scope = TargetScope.RhinoDocument,
            OperationName = "act",
            OperationVersion = "1.0.0",
            Parameters = new JObject(),
            ExpectedGeneration = expectedGeneration,
        };

        /// <summary>P12 —— 这条在修复前是红的:只改属性时 EffectSet 为空,世代原地不动。</summary>
        [Fact]
        public void InPlaceMutationAdvancesGeneration()
        {
            var (host, adapter, context) = Build(OperationMutability.Mutating, _ => { });
            adapter.InPlaceChanges = true;

            ExecutionReport report = host.Execute(Request(1), CancellationToken.None);

            Assert.Equal(ExecutionStatus.Succeeded, report.Status);
            Assert.True(report.Effects == null || report.Effects.IsEmpty);
            Assert.Equal(2, context.Generation);
            Assert.Equal(2, report.TargetInfo?.TargetGeneration);
        }

        [Fact]
        public void ObjectChurnStillAdvancesGeneration()
        {
            var (host, adapter, context) = Build(
                OperationMutability.Mutating, ctx => ctx.Objects.Add(Guid.NewGuid()));

            host.Execute(Request(1), CancellationToken.None);

            Assert.False(adapter.InPlaceChanges);
            Assert.Equal(2, context.Generation);
        }

        /// <summary>
        /// 反向:什么都没改就不许推进。否则「全部条目被跳过」这类操作会无谓作废调用方手里的世代,
        /// 把乐观并发变成悲观重试风暴。
        /// </summary>
        [Fact]
        public void EmptyMutationDoesNotAdvanceGeneration()
        {
            var (host, adapter, context) = Build(OperationMutability.Mutating, _ => { });

            host.Execute(Request(1), CancellationToken.None);

            Assert.Equal(0, adapter.AdvanceCalls);
            Assert.Equal(1, context.Generation);
        }

        /// <summary>P13。只读路径连跟踪都不该开 —— 开了就意味着咽喉点在只读上也做了宿主副作用。</summary>
        [Fact]
        public void ReadOnlyNeitherTracksNorAdvances()
        {
            var (host, adapter, context) = Build(OperationMutability.ReadOnly, _ => { });
            adapter.InPlaceChanges = true;

            host.Execute(Request(0), CancellationToken.None);

            Assert.Equal(0, adapter.BeginInPlaceCalls);
            Assert.Equal(0, adapter.AdvanceCalls);
            Assert.Equal(1, context.Generation);
        }

        /// <summary>
        /// 失败路径上,发生过原地写入就仍然推进世代 —— **有意为之**,不是漏判。
        ///
        /// 净状态可能已被回滚,那这次推进是多余的,代价是调用方在一条失败报告之后多取一次世代。
        /// 反向做法(信任回滚干净、因而不推进)的代价是:回滚不完整时残留的属性改动对下一个写入者
        /// 完全不可见,它拿旧世代直接覆盖。本仓不信任回滚完整性(<c>UndoInfo.Complete</c> 硬编码 false),
        /// 所以取安全那侧。
        /// </summary>
        [Fact]
        public void FailedRunWithInPlaceWritesStillAdvances()
        {
            var catalog = new OperationCatalog<Ctx>();
            var context = new Ctx();
            var adapter = new Adapter(context) { InPlaceChanges = true };
            catalog.Register<NoParams, Done>("act", "1.0.0",
                TargetScopeSelector.RhinoDocument, OperationMutability.Mutating,
                (_, __) => throw new InvalidOperationException("boom"));

            ExecutionReport report = new OperationHost<Ctx>(catalog, adapter)
                .Execute(Request(1), CancellationToken.None);

            Assert.Equal(ExecutionStatus.Failed, report.Status);
            Assert.Equal(2, context.Generation);
        }

        [Fact]
        public void FailedRunThatTouchedNothingDoesNotAdvance()
        {
            var catalog = new OperationCatalog<Ctx>();
            var context = new Ctx();
            var adapter = new Adapter(context);
            catalog.Register<NoParams, Done>("act", "1.0.0",
                TargetScopeSelector.RhinoDocument, OperationMutability.Mutating,
                (_, __) => throw new InvalidOperationException("boom"));

            new OperationHost<Ctx>(catalog, adapter).Execute(Request(1), CancellationToken.None);

            Assert.Equal(1, context.Generation);
        }

        [Fact]
        public void TrackingStartsBeforeTheHandlerRuns()
        {
            bool trackedFirst = false;
            var catalog = new OperationCatalog<Ctx>();
            var context = new Ctx();
            var probe = new Adapter(context);
            catalog.Register<NoParams, Done>("act", "1.0.0",
                TargetScopeSelector.RhinoDocument, OperationMutability.Mutating,
                (_, __) => { trackedFirst = probe.BeginInPlaceCalls == 1; return new Done(); });

            new OperationHost<Ctx>(catalog, probe).Execute(Request(1), CancellationToken.None);

            // 在 handler 之后才开始跟踪,等于漏掉 handler 自己造成的那些原地变更。
            Assert.True(trackedFirst);
        }

        /// <summary>
        /// PBT:世代推进当且仅当「有 id 增删」或「有原地变更」。
        /// 两个自变量各自独立取值,四种组合都必须落在这条判据上。
        /// </summary>
        [Fact]
        public void AdvancesExactlyWhenSomethingChanged()
        {
            Gen.Select(Gen.Bool, Gen.Bool, Gen.Int[0, 3]).Sample(triple =>
            {
                (bool churn, bool inPlace, int extra) = triple;

                var (host, adapter, context) = Build(OperationMutability.Mutating, ctx =>
                {
                    if (churn)
                    {
                        for (int i = 0; i <= extra; i++) ctx.Objects.Add(Guid.NewGuid());
                    }
                });
                adapter.InPlaceChanges = inPlace;

                host.Execute(Request(1), CancellationToken.None);

                long expected = churn || inPlace ? 2 : 1;
                return context.Generation == expected;
            });
        }
    }
}
