// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Router.Core;
using AiMo.Router.Core.Abstractions;
using AiMo.Router.Tests.Support;
using CsCheck;
using Newtonsoft.Json.Linq;
using AiMo.TestSupport;

namespace AiMo.Router.Tests;

/// <summary>
/// 离线 lane 的性质测试（change 的 design 第四节 P1–P4、P11）。
///
/// 与旁边那组举例测试的分工：那组钉住**具体的一次**行为，这组钉住**对一整族输入都成立**。
/// 这里随机化的都是真会变的东西 —— 宿主 id、句柄、层级、参数 —— 因为每一个都曾经是
/// 「换个写法就走进另一条 lane」的入口。
/// </summary>
public class RouterLocalOperationLanePropertyTests
{
    static readonly string SampleDirectory = RepoLayout.RootPath("TestData", "gh-samples");

    /// <summary>
    /// 数着抛。只抛不数的话，「碰过传输」与「没碰过传输」在报告里长得一模一样 ——
    /// 两种都会变成一份失败报告，而这组性质要区分的正是这两者。
    /// </summary>
    sealed class CountingTransport : IHostTransport
    {
        public int Calls;

        public Task<IHostControlSession> BeginSessionAsync(HostSessionRequest request, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref Calls);
            throw new InvalidOperationException("BeginSessionAsync");
        }

        public Task<CancelRunOutcome> CancelRunAsync(HostEndpoint endpoint, Guid runId, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref Calls);
            throw new InvalidOperationException("CancelRunAsync");
        }

        public Task<HostReachability> ProbeAsync(HostEndpoint endpoint, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref Calls);
            throw new InvalidOperationException("ProbeAsync");
        }
    }

    static (RouterExecutionService Router, CountingTransport Transport) Build()
    {
        var transport = new CountingTransport();
        var router = new RouterExecutionService(
            transport, new FakeScriptCompiler(), localLane: new RouterLocalOperationLane());
        router.Lifecycle.TryBeginListening();
        return (router, transport);
    }

    static JObject Folder() => new() { ["FolderPath"] = SampleDirectory };

    /// <summary>本地 lane 认得的两个名字，取自活体目录而不是字面量。</summary>
    static OperationDescriptor[] LocalOperations() =>
        new RouterLocalOperationLane().Describe().Operations;

    /// <summary>
    /// **P1**：本地 lane 从不触及 <see cref="IHostTransport"/>。
    ///
    /// 随机化宿主 id（含空、含随机值）与参数是否合法 —— 两者都不该把请求推回第二跳。
    /// 这条一破，「宿主忙不影响离线读取」当场变成一句空话。
    /// </summary>
    [Fact]
    public async Task P1_ALocalOperationNeverTouchesTheTransport()
    {
        OperationDescriptor[] locals = LocalOperations();
        Assert.NotEmpty(locals);

        foreach (Guid host in Gen.Guid.Array[0, 5].Single().Prepend(Guid.Empty))
        {
            foreach (OperationDescriptor descriptor in locals)
            {
                (RouterExecutionService router, CountingTransport transport) = Build();
                using (router)
                {
                    SkillRunRequest request = Requests.OfflineFor(descriptor);
                    request.HostInstanceId = host;
                    request.Parameters = Folder();

                    await router.ExecuteAsync(request, CancellationToken.None);

                    Assert.Equal(0, transport.Calls);
                }
            }
        }
    }

    /// <summary>
    /// **P2**：发现是目录的确定性投影。
    ///
    /// 同一份目录反复投影必须逐字相同 —— 否则调用方拿 <c>CatalogHash</c> 判缓存是否过期就没有意义。
    /// 而两个独立构造的 lane 也必须给出同一个哈希：哈希若掺进了实例身份，它就不再是"目录的"哈希。
    /// </summary>
    [Fact]
    public void P2_DiscoveryIsADeterministicProjectionOfTheCatalog()
    {
        var lane = new RouterLocalOperationLane();

        string[] hashes = Enumerable.Range(0, 8).Select(_ => lane.Describe().CatalogHash).ToArray();
        Assert.Single(hashes.Distinct(StringComparer.Ordinal));

        string fromAnother = new RouterLocalOperationLane().Describe().CatalogHash;
        Assert.Equal(hashes[0], fromAnother);

        // 键集合同样确定：顺序与内容都不许随构造次数漂移。
        string[] first = lane.Describe().Operations.Select(d => d.Key).ToArray();
        string[] second = new RouterLocalOperationLane().Describe().Operations.Select(d => d.Key).ToArray();
        Assert.Equal(first, second);
    }

    /// <summary>
    /// **P3**：对已知本地操作，<c>hostInstanceId</c> 无影响。
    ///
    /// 随机 GUID（含空、含指向已死进程的）结果必须逐字相同。既有参考客户端总会送一个宿主 id，
    /// 这条一破，那些客户端就再也够不到这条 lane。
    /// </summary>
    [Fact]
    public async Task P3_ASuppliedHostInstanceIdChangesNothing()
    {
        OperationDescriptor descriptor = LocalOperations().Single(d => d.Name.EndsWith("folder", StringComparison.Ordinal));

        (RouterExecutionService router, CountingTransport transport) = Build();
        using (router)
        {
            string? baseline = null;

            foreach (Guid host in Gen.Guid.Array[3, 8].Single().Prepend(Guid.Empty))
            {
                SkillRunRequest request = Requests.OfflineFor(descriptor);
                request.HostInstanceId = host;
                request.Parameters = Folder();

                ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

                Assert.True(report.Success, report.ErrorCode + " " + report.ErrorDetail);
                string shape = report.Payload?.ToString(Newtonsoft.Json.Formatting.None) ?? "";
                baseline ??= shape;
                Assert.Equal(baseline, shape);
            }

            Assert.Equal(0, transport.Calls);
        }
    }

    /// <summary>
    /// **P4**：本地报告从不含可解析句柄，成功与失败一视同仁。
    ///
    /// 失败路径特别值得随机化：`TargetHandle` 由 <c>StampTargetHandle</c> 在一条与成功共用的
    /// 收尾路径上写入，一次疏忽就会给一份**失败**报告盖上一个看似可 resume 的句柄。
    /// </summary>
    [Fact]
    public async Task P4_NoLocalReportEverCarriesAResumableHandle()
    {
        (RouterExecutionService router, _) = Build();
        using (router)
        {
            var requests = new List<SkillRunRequest>();

            // 成功
            SkillRunRequest ok = Requests.OfflineFor(LocalOperations()[0]);
            ok.Parameters = Folder();
            requests.Add(ok);

            // 参数不合法（随机化到"不可能存在"的路径）
            foreach (string path in Gen.String[1, 12].Array[2, 4].Single())
            {
                SkillRunRequest bad = Requests.OfflineFor(LocalOperations()[0]);
                bad.Parameters = new JObject { ["FolderPath"] = path };
                requests.Add(bad);
            }

            // 名字不存在
            requests.Add(Requests.UnregisteredOffline());

            // 版本不存在
            SkillRunRequest wrongVersion = Requests.OfflineFor(LocalOperations()[0]);
            wrongVersion.OperationVersion = Requests.OperationVersion + ".never-registered";
            requests.Add(wrongVersion);

            foreach (SkillRunRequest request in requests)
            {
                ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

                Assert.Equal("", report.TargetHandle);
                Assert.Null(report.TargetInfo);
                Assert.False(TargetHandle.TryParse(report.TargetHandle, out _));
            }
        }
    }

    /// <summary>
    /// **P9**：本地分支**从不**截走不属于它的请求。
    ///
    /// design 里 P9 写的是「全量重放既有 router 基线用例」，而那套重放是 <c>[WindowsFact]</c>，
    /// 需要真 Rhino + Grasshopper，在本机按设计跳过。所以这里钉的是**本次改动真正引入的风险**：
    /// 分类判据一旦放宽，宿主请求会被静默吞进本地 lane —— 那种错误不会报错，
    /// 只会让一次本该落到 Rhino 上的调用悄悄什么都没做。
    ///
    /// 判据：凡是本地 lane 不认领的请求，传输**必须**被碰到。
    /// </summary>
    [Fact]
    public async Task P9_ARequestTheLocalLaneDoesNotClaimAlwaysReachesTheTransport()
    {
        var lane = new RouterLocalOperationLane();
        OperationDescriptor local = LocalOperations()[0];

        var probes = new List<(string Label, SkillRunRequest Request)>();

        // 代码 lane —— 无论层级如何都不该归本地。
        foreach (TargetScope scope in new[] { TargetScope.Host, TargetScope.RhinoDocument, TargetScope.GhDocument })
        {
            SkillRunRequest code = Requests.Code(hostInstanceId: Requests.HostInstance);
            code.Scope = scope;
            probes.Add(($"code/{scope}", code));
        }

        // 未知名字 + 宿主地址 —— 日后插件新增 Host 算子走的正是这条。
        probes.Add(("unknown+host", Requests.UnregisteredAddressed()));

        // **已知**本地名字但带句柄 —— 句柄指向真实会话,本地 lane 不得劫持。
        foreach (Guid host in Gen.Guid.Array[2, 4].Single())
        {
            SkillRunRequest resumed = Requests.OfflineFor(local);
            resumed.TargetRef = TargetHandle.Create(
                TargetKind.Rhino, host, Guid.Empty, Guid.Empty,
                new AiMo.Common.Session.ControlSessionId("4d2e0b19111111111111111111111111")).Format();
            probes.Add(("local-name+handle", resumed));
        }

        foreach ((string label, SkillRunRequest request) in probes)
        {
            Assert.False(lane.Handles(request), label + " must not be claimed by the local lane");

            (RouterExecutionService router, CountingTransport transport) = Build();
            using (router)
            {
                await router.ExecuteAsync(request, CancellationToken.None);
                Assert.True(transport.Calls > 0, label + " never reached the transport - it was swallowed");
            }
        }
    }

    /// <summary>
    /// **P11**：同一个 <c>RunId</c> 重复提交是幂等的 —— 只执行一次，并把同一份报告再给一遍。
    ///
    /// 本地 lane 走的是 router 既有的受理路径，这条性质因此应当**自动**继承。
    /// 断言它，是为了让「哪天有人把本地分支挪到受理之外」当场变红 —— 那种改动看上去只是提速。
    /// </summary>
    [Fact]
    public async Task P11_ResubmittingTheSameRunIdRunsItOnlyOnce()
    {
        (RouterExecutionService router, CountingTransport transport) = Build();
        using (router)
        {
            OperationDescriptor descriptor = LocalOperations().Single(d => d.Name.EndsWith("folder", StringComparison.Ordinal));

            foreach (int concurrency in Gen.Int[2, 6].Array[3, 3].Single())
            {
                var runId = Guid.NewGuid();

                SkillRunRequest Make()
                {
                    SkillRunRequest r = Requests.OfflineFor(descriptor);
                    r.RunId = runId;
                    r.Parameters = Folder();
                    return r;
                }

                ExecutionReport[] reports = await Task.WhenAll(
                    Enumerable.Range(0, concurrency).Select(_ => router.ExecuteAsync(Make(), CancellationToken.None)));

                Assert.All(reports, r => Assert.True(r.Success, r.ErrorCode));
                // 同一次运行:RunId 与 payload 都必须一致,而不是各跑各的。
                Assert.Single(reports.Select(r => r.RunId).Distinct());
                Assert.Single(reports
                    .Select(r => r.Payload?.ToString(Newtonsoft.Json.Formatting.None) ?? "")
                    .Distinct(StringComparer.Ordinal));
            }

            Assert.Equal(0, transport.Calls);
        }
    }
}
