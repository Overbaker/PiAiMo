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
    /// Catalog 与咽喉点的不变量(P1 参数绑定 / P2 分派 / P3 EffectSet / P4 undo / P6 自描述)。
    /// 用一个记录式假宿主代替 Rhino:被测的是**顺序与拒绝面**,不是几何。
    /// </summary>
    public class OperationCatalogTests
    {
        sealed class Ctx
        {
            public List<Guid> Objects { get; } = new List<Guid>();
            public long Generation = 1;
        }

        /// <summary>
        /// Every field optional: since host-integration 9.1 the binder refuses a missing non-nullable value field
        /// (the schema always called them required), and these tests send partial payloads on purpose.
        /// </summary>
        sealed class Params
        {
            public string Name { get; set; } = "";
            public int? Count { get; set; }
            public double? Size { get; set; }
        }

        sealed class Result
        {
            public string Echo { get; set; } = "";
        }

        /// <summary>记录咽喉点对宿主做过什么,以及**做的顺序**。</summary>
        sealed class RecordingAdapter : IOperationHostAdapter<Ctx>
        {
            readonly Ctx context;
            public RecordingAdapter(Ctx context) => this.context = context;

            public List<string> Trace { get; } = new List<string>();
            public bool TargetResolvable = true;
            public bool UndoOpens = true;
            public int TargetResolveCount;

            public void InvokeOnHostThread(Action action) { Trace.Add("host-thread"); action(); }

            public bool TryResolveTarget(
                ExecutionRequest request, CancellationToken cancellationToken,
                out Ctx ctx, out string errorCode, out string detail)
            {
                TargetResolveCount++;
                Trace.Add("resolve-target");
                ctx = context;
                errorCode = TargetResolvable ? "" : SkillErrorCodes.TargetChanged;
                detail = "";
                return TargetResolvable;
            }

            public IReadOnlyCollection<Guid> SnapshotObjectIds(Ctx ctx) { Trace.Add("snapshot"); return ctx.Objects.ToList(); }

            public IOperationUndoScope? BeginUndo(Ctx ctx, Guid runId, string label)
            {
                Trace.Add("undo-begin");
                return UndoOpens ? new Scope(Trace) : null;
            }

            public GroundingSummary? CaptureGrounding(Ctx ctx, GroundingMode mode, EffectSet? effects)
            {
                Trace.Add("grounding");
                return mode == GroundingMode.None ? null : new GroundingSummary { Summary = $"{ctx.Objects.Count}" };
            }

            public long CurrentGeneration(Ctx ctx) => ctx.Generation;
            public void AdvanceGeneration(Ctx ctx) { Trace.Add("generation++"); ctx.Generation++; }

            /// <summary>把「宿主报告了一次原地变更」做成开关,让咽喉点的推进条件可被单独证伪。</summary>
            public bool InPlaceChanges;

            public void BeginInPlaceTracking(Ctx ctx) => Trace.Add("in-place-begin");
            public bool HasInPlaceChanges(Ctx ctx) => InPlaceChanges;

            sealed class Scope : IOperationUndoScope
            {
                readonly List<string> trace;
                public Scope(List<string> trace) => this.trace = trace;
                public bool IsOpen { get; private set; } = true;
                public void Rollback() { trace.Add("undo-rollback"); IsOpen = false; }
                public void Dispose() { trace.Add("undo-end"); IsOpen = false; }
            }
        }

        static (OperationHost<Ctx> Host, RecordingAdapter Adapter, Ctx Context) Build(
            Action<OperationCatalog<Ctx>> register)
        {
            var catalog = new OperationCatalog<Ctx>();
            register(catalog);
            var context = new Ctx();
            var adapter = new RecordingAdapter(context);
            return (new OperationHost<Ctx>(catalog, adapter), adapter, context);
        }

        static ExecutionRequest RequestFor(string name, string version, JObject parameters) => new ExecutionRequest
        {
            RunId = Guid.NewGuid(),
            Kind = ExecutionKind.Operation,
            Scope = TargetScope.RhinoDocument,
            OperationName = name,
            OperationVersion = version,
            Parameters = parameters,
        };

        /// <summary>mutating 必须携带精确世代(design §16),故成功路径的用例都得先对上。</summary>
        static ExecutionRequest MutatingRequest(string name, JObject parameters, long generation = 1)
        {
            ExecutionRequest request = RequestFor(name, "1.0.0", parameters);
            request.ExpectedGeneration = generation;
            return request;
        }

        static void RegisterEcho(OperationCatalog<Ctx> catalog) =>
            RegisterEcho(catalog, OperationMutability.ReadOnly);

        static void RegisterMutatingEcho(OperationCatalog<Ctx> catalog) =>
            RegisterEcho(catalog, OperationMutability.Mutating);

        static void RegisterEcho(OperationCatalog<Ctx> catalog, OperationMutability mutability) =>
            catalog.Register<Params, Result>("echo", "1.0.0",
                TargetScopeSelector.RhinoDocument, mutability,
                (ctx, p) => new Result { Echo = p.Name });

        // ---- P1 参数绑定 ----

        [Fact]
        public void UnknownParameterField_IsRejectedBeforeTouchingTheHost()
        {
            var (host, adapter, _) = Build(RegisterEcho);

            ExecutionReport report = host.Execute(
                RequestFor("echo", "1.0.0", JObject.Parse("{\"Name\":\"a\",\"Nmae\":\"typo\"}")),
                CancellationToken.None);

            Assert.Equal(SkillErrorCodes.InvalidOperationParameters, report.ErrorCode);
            // 关键不在报错,而在**一次宿主都没碰** —— 参数错的请求不该先去占住目标。
            Assert.Equal(0, adapter.TargetResolveCount);
            Assert.Empty(adapter.Trace);
        }

        [Theory]
        [InlineData("{\"Count\":\"not-a-number\"}")]           // 类型错
        [InlineData("{\"Size\":1e400}")]                       // 非有限数
        [InlineData("{\"Name\":{\"nested\":1}}")]              // 结构错
        public void MalformedParameters_AreRejectedBeforeTouchingTheHost(string json)
        {
            var (host, adapter, _) = Build(RegisterEcho);

            ExecutionReport report = host.Execute(
                RequestFor("echo", "1.0.0", JObject.Parse(json)), CancellationToken.None);

            Assert.Equal(SkillErrorCodes.InvalidOperationParameters, report.ErrorCode);
            Assert.Equal(0, adapter.TargetResolveCount);
        }

        /// <summary>
        /// 重复键的防线在**线上**,不在绑定期:参数一旦成为 JObject 就已经装不下重复键了
        /// (Newtonsoft 默认让后者覆盖前者)。所以这条必须在原始帧上验,否则等于没验。
        /// </summary>
        [Fact]
        public void DuplicateKeysInsideParameters_AreRejectedAtTheWire()
        {
            const string Anchor = "\"Parameters\":{}";
            string frame = Transport.ControlJson.Serialize(RequestFor("echo", "1.0.0", new JObject()));
            // 先断言锚点存在:否则改个命名策略就会让下面的替换静默失效,测试仍然「通过」。
            Assert.Contains(Anchor, frame);

            string tampered = frame.Replace(Anchor, "\"Parameters\":{\"radius\":1,\"radius\":2}");

            Assert.Throws<Newtonsoft.Json.JsonSerializationException>(
                () => Transport.ControlJson.Deserialize<ExecutionRequest>(tampered));
        }

        // ---- P2 分派 ----

        [Fact]
        public void UnknownName_And_UnknownVersion_HaveDistinctCodes()
        {
            var (host, _, _) = Build(RegisterEcho);

            Assert.Equal(SkillErrorCodes.OperationNotFound,
                host.Execute(RequestFor("nope", "1.0.0", new JObject()), CancellationToken.None).ErrorCode);
            Assert.Equal(SkillErrorCodes.OperationVersionUnsupported,
                host.Execute(RequestFor("echo", "2.0.0", new JObject()), CancellationToken.None).ErrorCode);
        }

        [Fact]
        public void NameMatching_IsOrdinalAndCaseSensitive()
        {
            // 大小写折叠会让「调 A 实际执行 B」成为可能,而操作会改用户文档。
            var (host, _, _) = Build(RegisterEcho);

            Assert.Equal(SkillErrorCodes.OperationNotFound,
                host.Execute(RequestFor("Echo", "1.0.0", new JObject()), CancellationToken.None).ErrorCode);
        }

        [Fact]
        public void DuplicateRegistration_FailsFast()
        {
            var catalog = new OperationCatalog<Ctx>();
            RegisterEcho(catalog);
            Assert.Throws<InvalidOperationException>(() => RegisterEcho(catalog));
        }

        [Fact]
        public void ScopeMismatch_IsRejected()
        {
            var (host, _, _) = Build(RegisterEcho);
            ExecutionRequest request = RequestFor("echo", "1.0.0", new JObject());
            request.Scope = TargetScope.GhDocument;

            Assert.Equal(SkillErrorCodes.OperationTargetMismatch,
                host.Execute(request, CancellationToken.None).ErrorCode);
        }

        /// <summary>
        /// 每一条失败路径都必须收敛成**恰好一个**合法终态报告 —— 没有半个报告、没有两个。
        /// 这里逐条走遍咽喉点里所有的 early return,而不是只测 happy path。
        /// </summary>
        [Fact]
        public void EveryFailurePath_ProducesExactlyOneValidTerminalReport()
        {
            (string Label, Func<ExecutionReport> Run)[] paths =
            {
                ("unknown-name", () => Build(RegisterEcho).Host
                    .Execute(RequestFor("nope", "1.0.0", new JObject()), CancellationToken.None)),
                ("unknown-version", () => Build(RegisterEcho).Host
                    .Execute(RequestFor("echo", "9.9.9", new JObject()), CancellationToken.None)),
                ("bad-parameters", () => Build(RegisterEcho).Host
                    .Execute(RequestFor("echo", "1.0.0", JObject.Parse("{\"Zz\":1}")), CancellationToken.None)),
                ("scope-mismatch", () =>
                {
                    ExecutionRequest request = RequestFor("echo", "1.0.0", new JObject());
                    request.Scope = TargetScope.GhDocument;
                    return Build(RegisterEcho).Host.Execute(request, CancellationToken.None);
                }),
                ("target-unresolvable", () =>
                {
                    (OperationHost<Ctx> host, RecordingAdapter adapter, _) = Build(RegisterEcho);
                    adapter.TargetResolvable = false;
                    return host.Execute(RequestFor("echo", "1.0.0", new JObject()), CancellationToken.None);
                }),
                ("generation-mismatch", () =>
                {
                    (OperationHost<Ctx> host, _, Ctx context) = Build(RegisterMutatingEcho);
                    context.Generation = 9;
                    ExecutionRequest request = RequestFor("echo", "1.0.0", new JObject());
                    request.ExpectedGeneration = 1;
                    return host.Execute(request, CancellationToken.None);
                }),
                ("cancelled", () => Build(RegisterEcho).Host
                    .Execute(RequestFor("echo", "1.0.0", new JObject()), new CancellationToken(canceled: true))),
                ("handler-threw", () => Build(catalog =>
                    catalog.Register<Params, Result>("echo", "1.0.0",
                        TargetScopeSelector.RhinoDocument, OperationMutability.Mutating,
                        (ctx, p) => throw new InvalidOperationException("boom"))).Host
                    .Execute(MutatingRequest("echo", new JObject()), CancellationToken.None)),
                ("mutating-without-generation", () => Build(RegisterMutatingEcho).Host
                    .Execute(RequestFor("echo", "1.0.0", new JObject()), CancellationToken.None)),
            };

            foreach ((string label, Func<ExecutionReport> run) in paths)
            {
                ExecutionReport report = run();
                Assert.True(report.IsValidTerminal(out string reason), $"{label}: {reason}");
                Assert.False(report.Success, label);
                Assert.NotEqual("", report.ErrorCode);
            }
        }

        // ---- P3 EffectSet / P4 undo ----

        [Fact]
        public void ReadOnlyOperation_OpensNoUndoAndReportsNoEffects()
        {
            var (host, adapter, _) = Build(RegisterEcho);

            ExecutionReport report = host.Execute(
                RequestFor("echo", "1.0.0", new JObject()), CancellationToken.None);

            Assert.True(report.Success);
            Assert.Null(report.Effects);
            Assert.Null(report.UndoInfo);
            Assert.DoesNotContain("undo-begin", adapter.Trace);
            Assert.DoesNotContain("snapshot", adapter.Trace);
        }

        [Fact]
        public void MutatingOperation_ReportsExactCreatedAndDeleted()
        {
            var (host, _, context) = Build(catalog =>
                catalog.Register<Params, Result>("mutate", "1.0.0",
                    TargetScopeSelector.RhinoDocument, OperationMutability.Mutating,
                    (ctx, p) =>
                    {
                        ctx.Objects.RemoveAt(0);
                        for (int i = 0; i < (p.Count ?? 0); i++) ctx.Objects.Add(Guid.NewGuid());
                        return new Result();
                    }));
            context.Objects.Add(Guid.NewGuid());

            ExecutionReport report = host.Execute(
                MutatingRequest("mutate", JObject.Parse("{\"Count\":3}")), CancellationToken.None);

            Assert.Equal(3, report.Effects!.CreatedCount);
            Assert.Equal(1, report.Effects.DeletedCount);
            Assert.Equal(3, report.Effects.CreatedIds.Length);
            Assert.Equal(2, context.Generation); // 有净变更才推进世代
        }

        [Fact]
        public void FailedMutation_RollsBackOnceAndStillReportsResidualEffects()
        {
            var (host, adapter, context) = Build(catalog =>
                catalog.Register<Params, Result>("boom", "1.0.0",
                    TargetScopeSelector.RhinoDocument, OperationMutability.Mutating,
                    (ctx, p) =>
                    {
                        ctx.Objects.Add(Guid.NewGuid());
                        throw new InvalidOperationException("handler failed");
                    }));

            ExecutionReport report = host.Execute(
                MutatingRequest("boom", new JObject()), CancellationToken.None);

            Assert.Equal(SkillErrorCodes.OperationExecutionFailed, report.ErrorCode);
            // 回滚恰好一次,且由咽喉点发起 —— handler 从不自己回滚。
            Assert.Single(adapter.Trace.Where(x => x == "undo-rollback"));
            // 残留必须可见:假宿主的 rollback 不真的撤销,于是那 1 个对象仍在 effects 里。
            Assert.Equal(1, report.Effects!.CreatedCount);
        }

        [Fact]
        public void HandlerPreconditionFailure_HasAStableNoEffectsCode()
        {
            var (host, _, _) = Build(catalog =>
                catalog.Register<Params, Result>("precondition", "1.0.0",
                    TargetScopeSelector.RhinoDocument, OperationMutability.Mutating,
                    (ctx, p) => throw new OperationBindingException("already open")));

            ExecutionReport report = host.Execute(
                MutatingRequest("precondition", new JObject()), CancellationToken.None);

            Assert.Equal(SkillErrorCodes.InvalidOperationParameters, report.ErrorCode);
            Assert.True(report.Effects!.IsEmpty);
        }

        [Fact]
        public void UndoInfo_StaysIncompleteForThisChange()
        {
            var (host, _, _) = Build(RegisterMutatingEcho);

            ExecutionReport report = host.Execute(
                MutatingRequest("echo", new JObject()), CancellationToken.None);

            Assert.False(report.UndoInfo!.Complete);
        }

        /// <summary>
        /// mutating 不带世代 = 请求方没有基于任何一版目标快照,必须拒(design §16)。
        /// 「0 表示不检查」那个选项一旦存在,所有调用方都会走它,乐观并发就等于没有。
        /// </summary>
        [Fact]
        public void AMutatingOperationWithoutAGeneration_IsRejected()
        {
            var (host, _, context) = Build(RegisterMutatingEcho);

            ExecutionReport report = host.Execute(
                RequestFor("echo", "1.0.0", new JObject()), CancellationToken.None);

            Assert.Equal(SkillErrorCodes.TargetGenerationMismatch, report.ErrorCode);
            // 拒绝要发生在改动之前:世代没被推进。
            Assert.Equal(1, context.Generation);
            // 重试所需的世代直接给出,免得调用方还得先跑一次只读操作。
            Assert.Equal(1, report.TargetInfo!.TargetGeneration);
        }

        /// <summary>只读操作不需要世代 —— 它本来就不会让任何人的快照失效。</summary>
        [Fact]
        public void AReadOnlyOperationNeedsNoGeneration()
        {
            var (host, _, _) = Build(RegisterEcho);

            Assert.True(host.Execute(
                RequestFor("echo", "1.0.0", new JObject()), CancellationToken.None).Success);
        }

        /// <summary>
        /// 报告必须带回**执行后**的世代,而且那个值要能原样作为下一次 expectedGeneration 用。
        /// 否则乐观并发是死的:调用方永远读到 0,永远只能发「不检查」的请求。
        /// </summary>
        [Fact]
        public void TheReportedGeneration_IsUsableAsTheNextExpectedGeneration()
        {
            var (host, _, context) = Build(RegisterMutatingEcho);
            context.Objects.Add(Guid.NewGuid());

            ExecutionReport first = host.Execute(
                MutatingRequest("echo", new JObject()), CancellationToken.None);

            long reported = first.TargetInfo!.TargetGeneration;
            Assert.Equal(context.Generation, reported);

            ExecutionRequest next = RequestFor("echo", "1.0.0", new JObject());
            next.ExpectedGeneration = reported;

            Assert.True(host.Execute(next, CancellationToken.None).Success);
        }

        [Fact]
        public void AFailedOperation_StillReportsTheGeneration()
        {
            // 失败后调用方更需要知道现在是第几代 —— 尤其当失败前已经改了一部分。
            var (host, _, _) = Build(catalog =>
                catalog.Register<Params, Result>("boom", "1.0.0",
                    TargetScopeSelector.RhinoDocument, OperationMutability.Mutating,
                    (ctx, p) => throw new InvalidOperationException("boom")));

            ExecutionReport report = host.Execute(
                MutatingRequest("boom", new JObject()), CancellationToken.None);

            Assert.False(report.Success);
            Assert.Equal(1, report.TargetInfo!.TargetGeneration);
        }

        [Fact]
        public void SessionIdentityStamping_DoesNotEraseTheGeneration()
        {
            // 管道层用会话身份补齐报告时的真实形状:身份来自会话,世代来自执行侧。
            var sessionTarget = new SkillRunTargetInfo
            {
                RhinoDocumentId = Guid.NewGuid(),
                DocumentName = "session.3dm",
                DocumentPath = @"C:\session.3dm",
            };

            SkillRunTargetInfo stamped = sessionTarget.WithGeneration(7);

            Assert.Equal(7, stamped.TargetGeneration);
            Assert.Equal(sessionTarget.RhinoDocumentId, stamped.RhinoDocumentId);
            Assert.Equal("session.3dm", stamped.DocumentName);
            Assert.Equal(0, sessionTarget.TargetGeneration); // 原对象不被改动:会话目标是共享的
        }

        [Fact]
        public void GenerationMismatch_IsRejected()
        {
            var (host, _, context) = Build(RegisterMutatingEcho);
            context.Generation = 7;
            ExecutionRequest request = RequestFor("echo", "1.0.0", new JObject());
            request.ExpectedGeneration = 3;

            ExecutionReport report = host.Execute(request, CancellationToken.None);

            Assert.Equal(SkillErrorCodes.TargetGenerationMismatch, report.ErrorCode);
            // 重试所需的当前世代必须是结构化字段,而不是只出现在 ErrorDetail 那句话里。
            Assert.Equal(7, report.TargetInfo!.TargetGeneration);
        }

        // ---- P6 自描述 ----

        [Fact]
        public void Describe_IsADeterministicProjectionOfLiveRegistrations()
        {
            var catalog = new OperationCatalog<Ctx>();
            RegisterEcho(catalog);
            CapabilityCatalog first = catalog.Describe();

            Assert.Single(first.Operations);
            Assert.Equal("echo@1.0.0", first.Operations[0].Key);
            Assert.Equal(first.CatalogHash, catalog.Describe().CatalogHash);

            // 增一个注册但**不碰任何自描述代码**,输出与哈希必须自动变化。
            catalog.Register<Params, Result>("second", "1.0.0",
                TargetScopeSelector.RhinoDocument, OperationMutability.ReadOnly, (ctx, p) => new Result());
            CapabilityCatalog second = catalog.Describe();

            Assert.Equal(2, second.Operations.Length);
            Assert.NotEqual(first.CatalogHash, second.CatalogHash);
        }

        [Fact]
        public void EverythingDescribed_IsDispatchable_AndViceVersa()
        {
            var (host, _, _) = Build(catalog =>
            {
                RegisterEcho(catalog);
                catalog.Register<Params, Result>("second", "1.0.0",
                    TargetScopeSelector.RhinoDocument, OperationMutability.ReadOnly, (ctx, p) => new Result());
            });

            var catalog2 = new OperationCatalog<Ctx>();
            RegisterEcho(catalog2);
            catalog2.Register<Params, Result>("second", "1.0.0",
                TargetScopeSelector.RhinoDocument, OperationMutability.ReadOnly, (ctx, p) => new Result());

            foreach (OperationDescriptor descriptor in catalog2.Describe().Operations)
            {
                ExecutionReport report = host.Execute(
                    RequestFor(descriptor.Name, descriptor.Version, new JObject()), CancellationToken.None);
                Assert.True(report.Success, $"{descriptor.Key} is described but not dispatchable: {report.ErrorCode}");
            }
        }

        // ---- P4 undo 轨迹 / P7 grounding 时序 ----

        /// <summary>
        /// P4:mutating 的 undo 轨迹必须精确 —— 开一次、关一次、不重复关。
        /// P7:grounding 必须在**最终 effects 之后**捕获,否则它描述的是一个中途状态,
        /// 而调用方会拿它当作"这一轮之后世界长什么样"来推理下一步。
        /// </summary>
        [Fact]
        public void TheFixedOrder_HoldsOnTheSuccessPath()
        {
            var (host, adapter, context) = Build(catalog =>
                catalog.Register<Params, Result>("mutate", "1.0.0",
                    TargetScopeSelector.RhinoDocument, OperationMutability.Mutating,
                    (ctx, p) => { ctx.Objects.Add(Guid.NewGuid()); return new Result(); }));

            ExecutionReport report = host.Execute(
                MutatingRequest("mutate", new JObject()), CancellationToken.None);

            Assert.True(report.Success);
            Assert.Equal(
                new[]
                {
                    "resolve-target",   // 目标先复验
                    "host-thread",      // 然后才进 UI 线程
                    "snapshot",         // pre-state:对象 id 集合
                    "in-place-begin",   // pre-state 的另一半:原地变更基准。两者都必须在 handler 之前
                    "undo-begin",       // undo 包住 handler
                    "snapshot",         // post-state → effects
                    "undo-end",         // 关记录
                    "grounding",        // effects 之后
                    "generation++",     // 有净变更或原地变更才推进
                },
                adapter.Trace);
        }

        [Fact]
        public void TheFixedOrder_HoldsOnTheFailurePath()
        {
            var (host, adapter, _) = Build(catalog =>
                catalog.Register<Params, Result>("boom", "1.0.0",
                    TargetScopeSelector.RhinoDocument, OperationMutability.Mutating,
                    (ctx, p) => throw new InvalidOperationException("boom")));

            host.Execute(MutatingRequest("boom", new JObject()), CancellationToken.None);

            // 回滚恰好一次、关闭恰好一次;grounding 仍在最后 —— 失败时调用方更需要知道现在长什么样。
            Assert.Equal(
                new[] { "resolve-target", "host-thread", "snapshot", "in-place-begin", "undo-begin", "undo-rollback", "snapshot", "undo-end", "grounding" },
                adapter.Trace);
            Assert.Single(adapter.Trace.Where(x => x == "undo-rollback"));
            Assert.Single(adapter.Trace.Where(x => x == "undo-end"));
        }

        [Fact]
        public void AnEmptyMutation_DoesNotAdvanceTheGeneration()
        {
            // 没改成什么就不该让别人的快照失效 —— 无谓的世代推进会让并发调用方全部被迫重试。
            var (host, adapter, context) = Build(RegisterMutatingEcho);

            host.Execute(MutatingRequest("echo", new JObject()), CancellationToken.None);

            Assert.DoesNotContain("generation++", adapter.Trace);
            Assert.Equal(1, context.Generation);
        }

        [Fact]
        public void GroundingIsClampedToItsBudget()
        {
            // Summary 档给了 Full 档的量,必须被截断并且**说出来** ——
            // 静默截断会让调用方把「被切掉的场景」当成完整场景。
            var grounding = new GroundingSummary { Summary = new string('x', GroundingLimits.FullBytes) };

            GroundingSummary clamped = GroundingLimits.Clamp(grounding, GroundingMode.Summary)!;

            Assert.True(System.Text.Encoding.UTF8.GetByteCount(clamped.Summary) <= GroundingLimits.SummaryBytes);
            Assert.Contains(clamped.Warnings, w => w.Contains("truncated", StringComparison.OrdinalIgnoreCase));
        }

        [Fact]
        public void ClampingNeverSplitsAMultiByteCharacter()
        {
            // 从字节中间切开会产出无法解码的 JSON —— 那不是"内容少了",是整帧废了。
            var grounding = new GroundingSummary { Summary = new string('汉', GroundingLimits.SummaryBytes) };

            GroundingSummary clamped = GroundingLimits.Clamp(grounding, GroundingMode.Summary)!;

            Assert.Equal(clamped.Summary, System.Text.Encoding.UTF8.GetString(
                System.Text.Encoding.UTF8.GetBytes(clamped.Summary)));
            Assert.DoesNotContain('�', clamped.Summary);
        }

        // ---- 生成式属性(P1 / P2 / P6) ----

        /// <summary>P1:任何**不在 DTO 上**的字段名都必须被拒,且拒绝发生在碰宿主之前。</summary>
        [Fact]
        public void P1_AnyUnknownParameterField_IsAlwaysRejectedBeforeTheHost() =>
            Generators.Text
                .Where(name => name.Length > 0 && name != "Name" && name != "Count" && name != "Size")
                .Sample(name =>
                {
                    var (host, adapter, _) = Build(RegisterEcho);
                    var parameters = new JObject { [name] = "x" };

                    ExecutionReport report = host.Execute(
                        RequestFor("echo", "1.0.0", parameters), CancellationToken.None);

                    return report.ErrorCode == SkillErrorCodes.InvalidOperationParameters
                        && adapter.TargetResolveCount == 0;
                }, iter: 300);

        /// <summary>P2:未注册的 (name, version) 永远不会执行到 handler —— 没有模糊匹配、没有隐式 latest。</summary>
        [Fact]
        public void P2_UnregisteredKeys_NeverReachAHandler() =>
            Gen.Select(Generators.Text, Generators.Text).Sample(pair =>
            {
                (string name, string version) = pair;
                if (name == "echo" && version == "1.0.0") return true;

                bool handlerRan = false;
                var (host, adapter, _) = Build(catalog =>
                    catalog.Register<Params, Result>("echo", "1.0.0",
                        TargetScopeSelector.RhinoDocument, OperationMutability.ReadOnly,
                        (ctx, p) => { handlerRan = true; return new Result(); }));

                ExecutionReport report = host.Execute(
                    RequestFor(name, version, new JObject()), CancellationToken.None);

                return !handlerRan
                    && adapter.TargetResolveCount == 0
                    && (report.ErrorCode == SkillErrorCodes.OperationNotFound
                        || report.ErrorCode == SkillErrorCodes.OperationVersionUnsupported);
            }, iter: 300);

        /// <summary>
        /// P6:自描述与注册**顺序**无关。否则同一套能力会因初始化顺序抖动而产生不同的 catalogHash,
        /// 调用方就无法用它判断「插件换了没有」。
        /// </summary>
        [Fact]
        public void P6_DescribeIsInvariantUnderRegistrationOrder()
        {
            string[] names = { "alpha", "beta", "gamma", "delta" };

            Gen.Shuffle(names, names.Length).Sample(order =>
            {
                var catalog = new OperationCatalog<Ctx>();
                foreach (string name in order)
                {
                    catalog.Register<Params, Result>(name, "1.0.0",
                        TargetScopeSelector.RhinoDocument, OperationMutability.ReadOnly,
                        (ctx, p) => new Result());
                }

                CapabilityCatalog described = catalog.Describe();
                return described.Operations.Select(d => d.Name).SequenceEqual(names.OrderBy(x => x, StringComparer.Ordinal))
                    && described.CatalogHash == Reference.CatalogHash;
            }, iter: 200);
        }

        static readonly CapabilityCatalog Reference = BuildReference();

        static CapabilityCatalog BuildReference()
        {
            var catalog = new OperationCatalog<Ctx>();
            foreach (string name in new[] { "alpha", "beta", "gamma", "delta" })
            {
                catalog.Register<Params, Result>(name, "1.0.0",
                    TargetScopeSelector.RhinoDocument, OperationMutability.ReadOnly,
                    (ctx, p) => new Result());
            }
            return catalog.Describe();
        }

        [Fact]
        public void GeneratedSchema_ClosesTheObject()
        {
            var catalog = new OperationCatalog<Ctx>();
            RegisterEcho(catalog);
            string schema = catalog.Describe().Operations[0].ParameterSchema;

            // additionalProperties:false 必须与绑定期拒绝未知字段的行为一致,否则 schema 在说谎。
            Assert.Contains("\"additionalProperties\":false", schema);
            Assert.Contains("\"Name\"", schema);
        }
    }
}
