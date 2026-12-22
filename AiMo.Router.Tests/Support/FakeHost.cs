// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Collections.Concurrent;
using System.Collections.Immutable;
using AiMo.Common.Execution;
using AiMo.Common.Session;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Router.Core.Abstractions;
using AiMo.Compile;

namespace AiMo.Router.Tests.Support;

/// <summary>
/// 可控的第二跳假实现。
///
/// 它存在的意义是把「取消有没有真的到宿主」「会话断了之后 router 怎么判」这类问题
/// 变成本机可证伪的断言 —— 这些在真机上要靠杀进程复现,而杀进程复现出来的现象每次都不一样。
/// </summary>
public sealed class FakeHostTransport : IHostTransport
{
    readonly ConcurrentQueue<Guid> cancelled = new();

    public string HostVersion { get; set; } = "8.0.test";

    public ImmutableArray<string> AssemblyPaths { get; set; } = ImmutableArray<string>.Empty;

    /// <summary>
    /// 默认是**纯 Rhino 族**的元数据 —— 真实 Rhino 会话回的就是这个形状(只有 RhinoDocumentId 与名字)。
    /// 早先这里同时填着 GH 的 DocumentId 与 InstanceId,于是每个 Rhino 用例都在拿一份自相矛盾的
    /// 元数据当合法输入,而 stamping 把多出来的组件段静默丢掉 —— 缺陷因此被断言固化成了预期行为。
    /// GH 族与错配形状由各自的用例显式设置。
    /// </summary>
    public SkillRunTargetInfo? ResolvedTarget { get; set; } = new SkillRunTargetInfo
    {
        RhinoDocumentId = Guid.Parse("44444444-4444-4444-4444-444444444444"),
        DocumentName = "fake.3dm",
        TargetGeneration = 7,
    };

    public HostReachability Reachability { get; set; } = HostReachability.Responsive;

    public ControlSessionId ControlSessionId { get; set; } =
        new ControlSessionId("33333333333333333333333333333333");

    /// <summary>建会话时抛这个 —— 用来测「宿主拒绝建会话」的稳定码保留。</summary>
    public Func<Exception>? OpenSessionThrows { get; set; }

    /// <summary>会话已经建立后让握手失败，用来钉住“后会话故障仍须回 handle”。</summary>
    public Func<Exception>? HandshakeThrows { get; set; }

    /// <summary>控制会话已建立后让执行管道连接失败，用来钉住 4.5a 的 stamping 窗口。</summary>
    public Func<Exception>? ConnectExecutionThrows { get; set; }

    /// <summary>
    /// 握手时回一份**不同于**控制响应的目标。默认为 null = 两处同一份。
    /// 没有它，握手后那次 handle 校验就永远只是重跑控制响应那一次的比对 ——
    /// 把它整段删掉都不会有测试变红。
    /// </summary>
    public SkillRunTargetInfo? HandshakeTarget { get; set; }

    public TargetHandle? RequestedTargetHandle { get; private set; }

    public HostEndpoint OpenedEndpoint { get; private set; }

    /// <summary>执行侧写进报告的世代。身份归会话、世代归执行侧 —— 两者来源不同,不能互相覆盖。</summary>
    public const long ExecutedGeneration = 42;

    /// <summary>执行体。默认立刻成功;测试可换成挂起的、抛错的、或等取消的。</summary>
    public Func<ExecutionRequest, CancellationToken, Task<ExecutionReport>> Execute { get; set; } =
        (request, _) =>
        {
            ExecutionReport report = ExecutionReport.Succeeded(request.RunId);
            // 只带世代、不带身份 —— 真实执行侧就是这么回的,而 router 若整个覆盖 TargetInfo
            // 就会把这个世代抹成 0,乐观并发随之失效。
            report.TargetInfo = new SkillRunTargetInfo { TargetGeneration = ExecutedGeneration };
            return Task.FromResult(report);
        };

    /// <summary>宿主收到的取消。「取消没到宿主」是这条链路最容易悄悄退化的地方。</summary>
    public IReadOnlyCollection<Guid> CancelledRuns => cancelled.ToArray();

    public int OpenedSessions;

    public Task<IHostControlSession> BeginSessionAsync(HostSessionRequest request, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (OpenSessionThrows != null) throw OpenSessionThrows();

        Interlocked.Increment(ref OpenedSessions);
        RequestedTargetHandle = request.TargetHandle;
        OpenedEndpoint = request.Endpoint;
        return Task.FromResult<IHostControlSession>(new ControlSession(this));
    }

    public Task<CancelRunOutcome> CancelRunAsync(HostEndpoint endpoint, Guid runId, CancellationToken cancellationToken)
    {
        cancelled.Enqueue(runId);
        return Task.FromResult(CancelRunOutcome.Accepted);
    }

    public Task<HostReachability> ProbeAsync(HostEndpoint endpoint, CancellationToken cancellationToken) =>
        Task.FromResult(Reachability);

    sealed class ControlSession : IHostControlSession
    {
        readonly FakeHostTransport host;

        public ControlSession(FakeHostTransport host) => this.host = host;

        public ControlSessionId ControlSessionId => host.ControlSessionId;

        public SkillRunTargetInfo? ResolvedTarget => host.ResolvedTarget;

        public Task<IHostExecutionSession> ConnectExecutionAsync(CancellationToken cancellationToken)
        {
            if (host.ConnectExecutionThrows != null) throw host.ConnectExecutionThrows();
            return Task.FromResult<IHostExecutionSession>(new Session(host));
        }
    }

    sealed class Session : IHostExecutionSession
    {
        readonly FakeHostTransport host;

        public Session(FakeHostTransport host) => this.host = host;

        public ControlSessionId ControlSessionId => host.ControlSessionId;

        public SkillRunTargetInfo? ResolvedTarget => host.ResolvedTarget;

        public Task<HostDescriptor> HandshakeAsync(CancellationToken cancellationToken)
        {
            if (host.HandshakeThrows != null) throw host.HandshakeThrows();
            return Task.FromResult(new HostDescriptor(
                host.HostVersion, host.AssemblyPaths, host.HandshakeTarget ?? host.ResolvedTarget));
        }

        public Task<ExecutionReport> ExecuteAsync(
            ExecutionRequest request, Action<string> onPrint, CancellationToken cancellationToken) =>
            host.Execute(request, cancellationToken);

        public ValueTask DisposeAsync() => ValueTask.CompletedTask;
    }
}

/// <summary>不跑 Roslyn 的编译器。产物路径是编造的 —— 断言关心的是**凭据**,不是字节。</summary>
public sealed class FakeScriptCompiler : IScriptCompiler
{
    readonly CompilationArtifactStore store = new(Path.Combine(Path.GetTempPath(), "aimo-router-tests"));

    public string? FailWith { get; set; }

    public int Compilations;

    /// <summary>编译期间等这个 —— 用来把取消注入到「编译中」这一段。</summary>
    public Func<CancellationToken, Task>? Delay { get; set; }

    public CompilationArtifactStore Artifacts => store;

    public async Task<CompilationLease> CompileAsync(
        ICompilerScript script, CompilationContext context, CancellationToken cancellationToken)
    {
        Interlocked.Increment(ref Compilations);
        if (Delay != null) await Delay(cancellationToken).ConfigureAwait(false);
        cancellationToken.ThrowIfCancellationRequested();

        if (FailWith != null) return CompilationLease.Failed(FailWith);

        string group = Guid.NewGuid().ToString();
        return store.Register(
            new CompiledResult(Path.Combine(store.Root, group + ".dll"), Path.Combine(store.Root, group + ".pdb")),
            cacheReferenced: true);
    }
}
