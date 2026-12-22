// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using AiMo.Router.Core;
using AiMo.Router.Core.Abstractions;
using AiMo.Router.Core.Runs;
using AiMo.Router.Tests.Support;
using CsCheck;

namespace AiMo.Router.Tests;

/// <summary>
/// 编排核心的端到端序列(task 4.6)。用假第二跳,所以整条「校验 → 解析 → 受理 → 会话 →
/// 握手 → 编译 → 执行 → 终态」在无 Rhino 的机器上被真正跑到 —— 而不是只被读过。
/// </summary>
public class RouterExecutionServiceTests
{
    static (RouterExecutionService Router, FakeHostTransport Host, FakeScriptCompiler Compiler) Build(
        int maxActiveRuns = 16)
    {
        var host = new FakeHostTransport();
        var compiler = new FakeScriptCompiler();
        var router = new RouterExecutionService(host, compiler, new RouterRunRegistry(maxActiveRuns), timeouts: TestTimeouts.Fast);
        router.Lifecycle.TryBeginListening();
        return (router, host, compiler);
    }

    [Fact]
    public async Task CodeLane_CompilesAfterHandshake_AndCarriesTheHostVersion()
    {
        (RouterExecutionService router, FakeHostTransport host, FakeScriptCompiler compiler) = Build();
        using (router)
        {
            host.HostVersion = "8.19.written-by-the-host";

            ExecutionReport report = await router.ExecuteAsync(Requests.Code(), CancellationToken.None);

            Assert.True(report.Success, report.ErrorCode + " " + report.ErrorDetail);
            Assert.True(report.CompileSucceeded);
            Assert.Equal(1, compiler.Compilations);
            Assert.Equal(1, host.OpenedSessions);
            // 身份归会话、世代归执行侧。整个赋回去会把执行侧刚写的世代抹成 0,
            // 于是调用方永远读到 0、永远给不出有意义的 expectedGeneration,乐观并发就成了摆设。
            Assert.Equal(FakeHostTransport.ExecutedGeneration, report.TargetInfo!.TargetGeneration);
            Assert.Equal(host.ResolvedTarget!.RhinoDocumentId, report.TargetInfo.RhinoDocumentId);
        }
    }

    /// <summary>operation lane 保持 operation 无关:不编译、不解析参数。</summary>
    [Fact]
    public async Task OperationLane_DoesNotCompile()
    {
        (RouterExecutionService router, _, FakeScriptCompiler compiler) = Build();
        using (router)
        {
            ExecutionReport report = await router.ExecuteAsync(
                Requests.Operation("describe_capabilities"), CancellationToken.None);

            Assert.True(report.Success, report.ErrorCode);
            Assert.Equal(0, compiler.Compilations);
        }
    }

    [Fact]
    public async Task EstablishedSession_StampsACanonicalTargetHandle()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            SkillRunRequest request = Requests.Code();

            ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.True(TargetHandle.TryParse(report.TargetHandle, out TargetHandle handle));
            Assert.Equal(TargetKind.Rhino, handle.Kind);
            Assert.Equal(AiMo.Common.ShortId.Of(request.HostInstanceId), handle.Host);
            Assert.Equal(AiMo.Common.ShortId.Of(host.ResolvedTarget!.RhinoDocumentId), handle.Document);
            Assert.Equal(TargetHandle.Absent, handle.Component);
            Assert.Equal(host.ControlSessionId.Value[..8], handle.Session);
        }
    }

    [Fact]
    public async Task FailureAfterSessionEstablishment_StillCarriesTheHandle()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            host.HandshakeThrows = () => new InvalidOperationException("handshake broke");

            ExecutionReport report = await router.ExecuteAsync(Requests.Code(), CancellationToken.None);

            Assert.False(report.Success);
            Assert.True(TargetHandle.TryParse(report.TargetHandle, out _));
        }
    }

    [Fact]
    public async Task ExecutionPipeConnectionFailure_AfterControlSession_StillCarriesTheHandle()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            host.ConnectExecutionThrows = () => new IOException("execution pipe did not appear");

            ExecutionReport report = await router.ExecuteAsync(Requests.Code(), CancellationToken.None);

            Assert.False(report.Success);
            Assert.True(TargetHandle.TryParse(report.TargetHandle, out _));
        }
    }

    [Fact]
    public async Task CanonicalTargetRef_IsPassedAsAResumeHandleAndRoutesByItsEmbeddedInstance()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            var hostId = new Guid("aaaaaaaa-1111-1111-1111-111111111111");
            string targetRef = TargetHandle.Create(
                TargetKind.Rhino,
                hostId,
                host.ResolvedTarget!.RhinoDocumentId,
                Guid.Empty,
                host.ControlSessionId).Format();
            SkillRunRequest request = Requests.Code(hostInstanceId: Guid.Empty);
            request.TargetRef = targetRef;

            ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.True(report.Success, report.ErrorCode + " " + report.ErrorDetail);
            Assert.Equal(TargetHandle.Parse(targetRef), host.RequestedTargetHandle);
            Assert.Equal(AiMo.Common.ShortId.Of(hostId), host.OpenedEndpoint.HostInstanceShort);
            Assert.Equal(Guid.Empty, host.OpenedEndpoint.HostInstanceId);
            Assert.Equal(targetRef, report.TargetHandle);
        }
    }

    [Fact]
    public async Task NonCanonicalTargetRef_IsRejectedBeforeAControlSessionExists()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            SkillRunRequest request = Requests.Code();
            request.TargetRef = "AIMO:RHINO/h=not-a-handle";

            ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.Equal(SkillErrorCodes.InvalidTargetHandle, report.ErrorCode);
            Assert.Equal("", report.TargetHandle);
            Assert.Equal(0, host.OpenedSessions);
        }
    }

    /// <summary>
    /// task 4.7:handle 与选择器同时出现就必须完全一致。**不定义优先级规则** —— 挑一个
    /// 就等于让另一个被无声忽略,而调用方无从知道自己指的目标已经被换掉了。
    /// </summary>
    [Fact]
    public async Task TargetRefThatContradictsTheSelectors_IsRejectedBeforeAControlSessionExists()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            SkillRunRequest request = Requests.Code();
            request.Target.RhinoDocumentId = Guid.NewGuid();
            request.TargetRef = TargetHandle.Create(
                TargetKind.Rhino, request.HostInstanceId, Guid.NewGuid(), Guid.Empty, host.ControlSessionId).Format();

            ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.Equal(SkillErrorCodes.InvalidTargetHandle, report.ErrorCode);
            Assert.Equal("", report.TargetHandle);
            Assert.Equal(0, host.OpenedSessions);
        }
    }

    /// <summary>
    /// task 4.7 的另一半:kind 取自请求而 d/t 取自宿主元数据。两者不同族时 Rhino 分支只能把
    /// 组件段丢掉 —— 于是拼出一个规范但**指向错误**的 handle,一路带到下一跳才失败。
    /// </summary>
    [Fact]
    public async Task HostMetadataOfTheWrongFamily_FailsInsteadOfStampingAMisleadingHandle()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            host.ResolvedTarget = new SkillRunTargetInfo
            {
                RhinoDocumentId = Guid.NewGuid(),
                DocumentId = Guid.NewGuid(),
                InstanceId = Guid.NewGuid(),
            };

            ExecutionReport report = await router.ExecuteAsync(Requests.Code(), CancellationToken.None);

            Assert.Equal(SkillErrorCodes.HostProtocolViolation, report.ErrorCode);
            Assert.Equal("", report.TargetHandle);
        }
    }

    /// <summary>
    /// 宿主元数据自洽这一关**不因 resume 而放行** —— resume 沿用调用方的 handle、不拼新的,
    /// 但宿主回一份自相矛盾的元数据本身就是协议违规,与这一跳拼不拼 handle 无关。
    /// </summary>
    [Fact]
    public async Task HostMetadataOfTheWrongFamily_FailsOnResumeToo()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            host.ResolvedTarget = new SkillRunTargetInfo
            {
                RhinoDocumentId = Guid.NewGuid(),
                InstanceId = Guid.NewGuid(),
            };
            SkillRunRequest request = Requests.Code(hostInstanceId: Guid.Empty);
            request.TargetRef = TargetHandle.Create(
                TargetKind.Rhino, new Guid("aaaaaaaa-1111-1111-1111-111111111111"),
                Guid.Empty, Guid.Empty, host.ControlSessionId).Format();

            ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.Equal(SkillErrorCodes.HostProtocolViolation, report.ErrorCode);
        }
    }

    /// <summary>
    /// GH 分支的 stamping:文档段取**画布文档**、组件段取组件实例。
    /// Rhino 用例覆盖不到它 —— 那条路径的组件段恒为 <see cref="TargetHandle.Absent"/>。
    /// </summary>
    [Fact]
    public async Task GrasshopperSession_StampsTheCanvasDocumentAndTheComponent()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            var canvasDocument = Guid.NewGuid();
            var component = Guid.NewGuid();
            host.ResolvedTarget = new SkillRunTargetInfo
            {
                // GH 会话同时回宿主 Rhino 文档 —— 它在 handle 里没有对应段,不该泄进任何一段。
                RhinoDocumentId = Guid.NewGuid(),
                DocumentId = canvasDocument,
                InstanceId = component,
            };
            // 走 operation lane:stamping 与代码 lane 无关,而 GH 代码 lane 还要求源码
            // 真能编译成 GrasshopperScript —— 那是另一件事的断言。
            SkillRunRequest request = Requests.Operation("gh_get_component_info");
            request.Target = new SkillRunTargetSelector { Kind = TargetKind.Grasshopper };
            request.Scope = TargetScope.GhComponent;

            ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.True(report.Success, report.ErrorCode + " " + report.ErrorDetail);
            Assert.True(TargetHandle.TryParse(report.TargetHandle, out TargetHandle handle));
            Assert.Equal(TargetKind.Grasshopper, handle.Kind);
            Assert.Equal(AiMo.Common.ShortId.Of(canvasDocument), handle.Document);
            Assert.Equal(AiMo.Common.ShortId.Of(component), handle.Component);
        }
    }

    /// <summary>
    /// task 4.20:resume 成功、但宿主回来的活体目标已经不是 handle 描述的那一个 → `TargetChanged`。
    ///
    /// 这条在真机上的成因是 `s=` 只有 8hex:调用方那条绑定被 LRU 淘汰后,另一条同前缀的绑定
    /// 仍会被宿主当作命中,于是 resume 落在**别人的目标**上 —— 而宿主自己看不出来
    /// (resume 的控制帧不带 `d`/`t`),只有 Router 手里同时有 handle 与活体元数据。
    /// </summary>
    [Fact]
    public async Task ResumeThatLandsOnADifferentTarget_IsTargetChanged()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            var hostId = new Guid("aaaaaaaa-1111-1111-1111-111111111111");
            SkillRunRequest request = Requests.Code(hostInstanceId: Guid.Empty);
            request.TargetRef = TargetHandle.Create(
                TargetKind.Rhino, hostId, Guid.NewGuid(), Guid.Empty, host.ControlSessionId).Format();

            // 宿主恢复到了另一份文档上 —— 它自己认为一切正常。
            ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.Equal(SkillErrorCodes.TargetChanged, report.ErrorCode);
            // 判死的是这次 run，不是那个会话:控制会话确实已经建立且可 resume，
            // 报告仍必须带上 handle —— 否则调用方会以为会话压根没建成。
            Assert.Equal(request.TargetRef, report.TargetHandle);
        }
    }

    /// <summary>
    /// 握手后那次校验必须是**独立**的一次判定。假宿主两处回同一份目标时，
    /// 把握手后那段整个删掉也不会有测试变红 —— 于是这里让握手回一份漂移过的目标。
    /// </summary>
    [Fact]
    public async Task ResumeThatDriftsOnlyAtHandshake_IsStillTargetChanged()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            var hostId = new Guid("aaaaaaaa-1111-1111-1111-111111111111");
            host.HandshakeTarget = new SkillRunTargetInfo { RhinoDocumentId = Guid.NewGuid() };
            SkillRunRequest request = Requests.Code(hostInstanceId: Guid.Empty);
            // 控制响应那一份是对得上的，只有握手那份漂了。
            request.TargetRef = TargetHandle.Create(
                TargetKind.Rhino, hostId, host.ResolvedTarget!.RhinoDocumentId, Guid.Empty,
                host.ControlSessionId).Format();

            ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.Equal(SkillErrorCodes.TargetChanged, report.ErrorCode);
            Assert.Equal(request.TargetRef, report.TargetHandle);
        }
    }

    /// <summary>resume 落在同一个目标上时不许误报 —— 否则每一次正常 resume 都会被判漂移。</summary>
    [Fact]
    public async Task ResumeThatLandsOnTheSameTarget_Succeeds()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            var hostId = new Guid("aaaaaaaa-1111-1111-1111-111111111111");
            SkillRunRequest request = Requests.Code(hostInstanceId: Guid.Empty);
            request.TargetRef = TargetHandle.Create(
                TargetKind.Rhino, hostId, host.ResolvedTarget!.RhinoDocumentId, Guid.Empty,
                host.ControlSessionId).Format();

            ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.True(report.Success, report.ErrorCode + " " + report.ErrorDetail);
        }
    }

    /// <summary>
    /// PBT **P8 摘要含 handle**(task 4.9):同一 `RunId` 换一个 handle 重发**必须被拒**,
    /// 而不是当成重试把上一次的报告再给一遍 —— 那份报告说的是另一个目标。
    /// </summary>
    [Fact]
    public async Task SameRunIdWithADifferentHandle_IsRejectedRatherThanReplayed()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            Guid runId = Guid.NewGuid();
            var hostId = new Guid("aaaaaaaa-1111-1111-1111-111111111111");
            SkillRunRequest first = Requests.Code(runId, hostInstanceId: Guid.Empty);
            // 文档段必须是宿主活体那一份 —— 4.20 起,handle 说"无文档"而宿主回一个文档就是漂移。
            first.TargetRef = TargetHandle.Create(
                TargetKind.Rhino, hostId, host.ResolvedTarget!.RhinoDocumentId, Guid.Empty,
                host.ControlSessionId).Format();

            ExecutionReport accepted = await router.ExecuteAsync(first, CancellationToken.None);
            Assert.True(accepted.Success, accepted.ErrorCode + " " + accepted.ErrorDetail);

            SkillRunRequest second = Requests.Code(runId, hostInstanceId: Guid.Empty);
            second.TargetRef = TargetHandle.Create(
                TargetKind.Rhino, hostId, host.ResolvedTarget!.RhinoDocumentId, Guid.Empty,
                new AiMo.Common.Session.ControlSessionId(Guid.NewGuid().ToString("N"))).Format();

            ExecutionReport rejected = await router.ExecuteAsync(second, CancellationToken.None);

            Assert.Equal(SkillErrorCodes.InvalidRequest, rejected.ErrorCode);
            Assert.NotEqual(accepted.Status, rejected.Status);
            // 被拒的那次绝不许碰宿主:它换的是目标,不是重试。
            Assert.Equal(1, host.OpenedSessions);
        }
    }

    /// <summary>
    /// 空 `AgentId` 必须在**建会话之前**被判死。
    ///
    /// 缺陷 11.4:两个宿主都只在 `AgentId` 非空时写绑定,而 handle 是会话建成后无条件盖上去的 ——
    /// 于是空 agent 的调用方拿到一个语法合法、却永远 resume 不了的 handle,
    /// 并且要到 resume 失败那一刻才发现。
    ///
    /// **`OpenedSessions == 0` 是这条测试的关键断言**:只把 handle 摘掉、却仍然建会话,
    /// 等于把宿主侧的资源泄漏原样留在那里,只是让调用方看不见而已。
    /// </summary>
    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public async Task AnEmptyAgentId_IsRejectedBeforeAnySessionIsOpened(string agentId)
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            SkillRunRequest request = Requests.Code();
            request.AgentId = agentId;

            ExecutionReport rejected = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.Equal(SkillErrorCodes.InvalidRequest, rejected.ErrorCode);
            Assert.False(rejected.Success);
            Assert.Equal(0, host.OpenedSessions);
            // 拒绝之后绝不能留下一个"看起来可恢复"的 handle。
            Assert.True(string.IsNullOrEmpty(rejected.TargetHandle));
        }
    }

    /// <summary>
    /// 带答案却沿用旧 `RunId` 的重试必须**被 router 拒掉**,而不只是"摘要不一样"。
    ///
    /// 既有的 P12(`RouterRequestDigestTests`)只断言摘要会变 —— 那证明的是哈希行为,
    /// 不是拒绝行为:把 `ValidateRequest` 里那条闸整个删掉,P12 照样全绿。
    /// 这条把缺的那一半补上(2026-08-05 gemini 审查指出)。
    /// </summary>
    [Fact]
    public async Task ARetryCarryingAnswersUnderTheOriginalRunId_IsRejected()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            SkillRunRequest request = Requests.Code();
            request.ContinuationOfRunId = request.RunId;
            request.InputResponses = new AiMo.Common.Execution.InputResponses
            {
                InputRequestId = Guid.NewGuid(),
            };

            ExecutionReport rejected = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.Equal(SkillErrorCodes.InvalidRequest, rejected.ErrorCode);
            Assert.Equal(0, host.OpenedSessions);
        }
    }

    /// <summary>operation lane 走同一条闸 —— 身份要求与执行种类无关。</summary>
    [Fact]
    public async Task AnEmptyAgentId_IsRejectedOnTheOperationLaneToo()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            SkillRunRequest request = Requests.Operation("describe_capabilities");
            request.AgentId = "";

            ExecutionReport rejected = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.Equal(SkillErrorCodes.InvalidRequest, rejected.ErrorCode);
            Assert.Equal(0, host.OpenedSessions);
        }
    }

    /// <summary>同一 `RunId` 带**同一个** handle 重发仍是重试 —— 幂等不能被 4.9 顺手打破。</summary>
    [Fact]
    public async Task SameRunIdWithTheSameHandle_StaysIdempotent()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            Guid runId = Guid.NewGuid();
            string targetRef = TargetHandle.Create(
                TargetKind.Rhino, new Guid("aaaaaaaa-1111-1111-1111-111111111111"),
                host.ResolvedTarget!.RhinoDocumentId, Guid.Empty, host.ControlSessionId).Format();

            SkillRunRequest first = Requests.Code(runId, hostInstanceId: Guid.Empty);
            first.TargetRef = targetRef;
            SkillRunRequest retry = Requests.Code(runId, hostInstanceId: Guid.Empty);
            retry.TargetRef = targetRef;

            ExecutionReport accepted = await router.ExecuteAsync(first, CancellationToken.None);
            ExecutionReport replayed = await router.ExecuteAsync(retry, CancellationToken.None);

            Assert.True(replayed.Success, replayed.ErrorCode + " " + replayed.ErrorDetail);
            Assert.Equal(accepted.TargetHandle, replayed.TargetHandle);
            Assert.Equal(1, host.OpenedSessions);
        }
    }

    [Fact]
    public async Task RejectionBeforeSessionEstablishment_LeavesTheHandleEmpty()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            ExecutionReport report = await router.ExecuteAsync(
                Requests.Code(deadlineSeconds: -1), CancellationToken.None);

            Assert.Equal(SkillErrorCodes.RequestExpired, report.ErrorCode);
            Assert.Equal("", report.TargetHandle);
            Assert.Equal(0, host.OpenedSessions);
        }
    }

    /// <summary>
    /// PBT **P12 重试必须换 ID**(task 5.10):带答案沿用旧 `RunId` 重发必被拒。
    ///
    /// 这条挡的是一次**静默的空转**:摘要若不含答案，带答案的重试与原请求摘要相同，
    /// 幂等会把它当成原请求的重投、把那份 `InputRequired` 报告再给一遍 —— 答案根本不会被执行，
    /// 而调用方看到的是"又被问了一次"。
    /// </summary>
    [Fact]
    public void P12_AnsweringUnderTheOldRunId_ChangesTheDigest() =>
        Gen.Select(Gen.Guid, Gen.Guid, Gen.Guid, Gen.Guid)
            .Sample(t =>
            {
                (Guid runId, Guid requestId, Guid keySeed, Guid answerSeed) = t;
                string key = keySeed.ToString("N");
                string answer = answerSeed.ToString("N");

                SkillRunRequest asked = Requests.Code(runId);
                SkillRunRequest answered = Requests.Code(runId, code: asked.FullCode);
                answered.ContinuationOfRunId = runId;
                answered.InputResponses = new InputResponses
                {
                    InputRequestId = requestId,
                    Answers = { [key] = answer },
                };

                Assert.NotEqual(RouterRequestDigest.Of(asked), RouterRequestDigest.Of(answered));
            }, iter: 300);

    /// <summary>同一次重试原样重发仍然幂等 —— 否则 5.10 这条规则会顺手打掉断线重连。</summary>
    [Fact]
    public void P12_TheSameRetryResentVerbatim_KeepsItsDigest() =>
        Gen.Select(Gen.Guid, Gen.Guid).Sample(t =>
        {
            (Guid continuation, Guid requestId) = t;
            Guid runId = Guid.NewGuid();
            string code = Requests.TrivialCode;

            SkillRunRequest Build()
            {
                SkillRunRequest request = Requests.Code(runId, code: code);
                request.ContinuationOfRunId = continuation;
                request.InputResponses = new InputResponses
                {
                    InputRequestId = requestId,
                    // 书写顺序相反：字典顺序无语义，摘要必须归一，否则一次合法重投会被判成 RunId 复用。
                    Answers = { ["b"] = "2", ["a"] = "1" },
                };
                return request;
            }

            SkillRunRequest reordered = Build();
            reordered.InputResponses!.Answers = new Dictionary<string, string>(StringComparer.Ordinal)
            {
                ["a"] = "1",
                ["b"] = "2",
            };

            Assert.Equal(RouterRequestDigest.Of(Build()), RouterRequestDigest.Of(reordered));
        }, iter: 200);

    /// <summary>
    /// 只差键**大小写**的两份答案是同一份 —— 传输层把仅大小写不同的键判成重复键，
    /// 字典也按 `OrdinalIgnoreCase` 判等，摘要不跟着归一就会让同一次重试拿到两个身份。
    /// </summary>
    [Fact]
    public void P12_AnswerKeyCasing_DoesNotChangeTheDigest()
    {
        Guid runId = Guid.NewGuid();
        Guid continuation = Guid.NewGuid();
        var requestId = Guid.NewGuid();

        SkillRunRequest WithKey(string key)
        {
            SkillRunRequest request = Requests.Code(runId);
            request.ContinuationOfRunId = continuation;
            request.InputResponses = new InputResponses { InputRequestId = requestId };
            // 字典按 OrdinalIgnoreCase 判等，所以存下来的是**先写进去的那个拼法**。
            request.InputResponses.Answers![key] = "same-answer";
            return request;
        }

        Assert.Equal(RouterRequestDigest.Of(WithKey("Layer")), RouterRequestDigest.Of(WithKey("layer")));
        Assert.Equal(RouterRequestDigest.Of(WithKey("LAYER")), RouterRequestDigest.Of(WithKey("layer")));
    }

    /// <summary>答案本身也必须进摘要：换一个答案就是换一件要做的事。</summary>
    [Fact]
    public void P12_ADifferentAnswer_IsADifferentRequest()
    {
        Guid runId = Guid.NewGuid();
        var requestId = Guid.NewGuid();

        SkillRunRequest WithAnswer(string value)
        {
            SkillRunRequest request = Requests.Code(runId);
            request.ContinuationOfRunId = Guid.NewGuid();
            request.InputResponses = new InputResponses
            {
                InputRequestId = requestId,
                Answers = { ["choice"] = value },
            };
            return request;
        }

        SkillRunRequest yes = WithAnswer("yes");
        SkillRunRequest no = WithAnswer("no");
        // 两者只差答案 —— ContinuationOfRunId 各自随机，所以先对齐它再比。
        no.ContinuationOfRunId = yes.ContinuationOfRunId;

        Assert.NotEqual(RouterRequestDigest.Of(yes), RouterRequestDigest.Of(no));

        SkillRunRequest otherQuestion = WithAnswer("yes");
        otherQuestion.ContinuationOfRunId = yes.ContinuationOfRunId;
        otherQuestion.InputResponses!.InputRequestId = Guid.NewGuid();
        Assert.NotEqual(RouterRequestDigest.Of(yes), RouterRequestDigest.Of(otherQuestion));
    }

    /// <summary>语法层面的拒绝必须发生在**碰宿主之前** —— 失败的请求不该占住一次目标 lease。</summary>
    [Fact]
    public async Task SyntaxRejection_NeverOpensASession()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            SkillRunRequest request = Requests.Code(code: "class Broken { void M( }");

            ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.False(report.Success);
            Assert.Equal(0, host.OpenedSessions);
        }
    }

    [Fact]
    public async Task CompileFailure_ReportsDiagnostics_AndNeverExecutes()
    {
        (RouterExecutionService router, FakeHostTransport host, FakeScriptCompiler compiler) = Build();
        using (router)
        {
            compiler.FailWith = "[CS1002] Line 1: ; expected";
            int executed = 0;
            host.Execute = (request, _) => { Interlocked.Increment(ref executed); return Task.FromResult(ExecutionReport.Succeeded(request.RunId)); };

            ExecutionReport report = await router.ExecuteAsync(Requests.Code(), CancellationToken.None);

            Assert.Equal(SkillErrorCodes.CompileFailed, report.ErrorCode);
            Assert.Contains("CS1002", report.CompileDiagnostics.Single());
            Assert.Equal(0, executed);
        }
    }

    [Theory]
    [InlineData("[CS0103] Line 1: The name 'Grasshopper' does not exist in the current context", "gh_types_in_rhino_lane")]
    [InlineData("[CS0400] Line 1: The namespace 'GH_IO' could not be found in the global namespace", "gh_types_in_rhino_lane")]
    [InlineData("[CS0234] Line 1: The type 'Missing' does not exist in namespace 'GH_IO'", "gh_types_in_rhino_lane")]
    [InlineData("[CS0246] Line 1: The type 'Grasshopper.Kernel' could not be found", "gh_types_in_rhino_lane")]
    [InlineData("[CS0103] Line 1: The name 'GH_Count' does not exist in the current context", "CompileFailed")]
    public async Task GhLaneCompileFailure_MapsOnlyGhNamesAndNeverExecutes(string diagnostic, string expectedCode)
    {
        (RouterExecutionService router, FakeHostTransport host, FakeScriptCompiler compiler) = Build();
        using (router)
        {
            compiler.FailWith = diagnostic;
            int executed = 0;
            host.Execute = (request, _) => { executed++; return Task.FromResult(ExecutionReport.Succeeded(request.RunId)); };
            ExecutionReport report = await router.ExecuteAsync(Requests.Code(), CancellationToken.None);
            Assert.Equal(expectedCode, report.ErrorCode);
            Assert.Equal(diagnostic, Assert.Single(report.CompileDiagnostics));
            Assert.Equal(0, executed);
        }
    }

    [Fact]
    public async Task ExpiredRequest_IsRejectedBeforeAnythingHappens()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            SkillRunRequest request = Requests.Code(deadlineSeconds: -1);

            ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.Equal(SkillErrorCodes.RequestExpired, report.ErrorCode);
            Assert.Equal(ExecutionStatus.TimedOut, report.Status);
            Assert.Equal(0, host.OpenedSessions);
        }
    }

    /// <summary>幂等:同 RunId 同内容重投,**不重跑**,拿回同一份终态。</summary>
    [Fact]
    public async Task ReplayingTheSameRun_ReturnsTheSameReport_WithoutRerunning()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            Guid runId = Guid.NewGuid();
            ExecutionReport first = await router.ExecuteAsync(Requests.Code(runId), CancellationToken.None);
            ExecutionReport second = await router.ExecuteAsync(Requests.Code(runId), CancellationToken.None);

            Assert.Same(first, second);
            Assert.Equal(1, host.OpenedSessions);
        }
    }

    /// <summary>
    /// **并发**重投:两个调用同时带着同一个 RunId 与同一份内容进来。
    /// 一个执行、一个等,两个拿到同一份报告,而且**谁都不会挂着** ——
    /// 只要有任何一条路径能不发布终态就返回,等待者就永远等下去,而它等的是一次早已结束的运行。
    /// </summary>
    [Fact]
    public async Task ConcurrentReplays_BothGetTheSameReport_AndNeitherHangs()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            var release = new TaskCompletionSource();
            host.Execute = async (request, _) =>
            {
                await release.Task;
                return ExecutionReport.Succeeded(request.RunId);
            };

            Guid runId = Guid.NewGuid();
            Task<ExecutionReport> first = router.ExecuteAsync(Requests.Code(runId), CancellationToken.None);
            while (router.Registry.ActiveCount == 0) await Task.Delay(5);
            Task<ExecutionReport> second = router.ExecuteAsync(Requests.Code(runId), CancellationToken.None);

            release.SetResult();
            ExecutionReport[] reports = await Task.WhenAll(first, second).WaitAsync(TimeSpan.FromSeconds(10));

            Assert.Same(reports[0], reports[1]);
            Assert.Equal(1, host.OpenedSessions);
        }
    }

    /// <summary>每一条受理过的 run,返回时都必须已经有终态 —— 否则重投者会等一个永远不来的结果。</summary>
    [Fact]
    public async Task EveryAdmittedRun_LeavesAPublishedTerminal()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            host.OpenSessionThrows = () => new InvalidOperationException("something nobody anticipated");

            SkillRunRequest request = Requests.Code();
            await router.ExecuteAsync(request, CancellationToken.None);

            RouterRunEntry? entry = router.Registry.Find(request.RunId);
            Assert.NotNull(entry);
            Assert.True(entry!.IsTerminal);
            Assert.True(entry.Completion.IsCompleted);
        }
    }

    /// <summary>同 RunId 换了内容 —— 标识被复用了。拒绝,且**不覆盖**既有那次。</summary>
    [Fact]
    public async Task ReusingARunIdForDifferentWork_IsRejected()
    {
        (RouterExecutionService router, _, _) = Build();
        using (router)
        {
            Guid runId = Guid.NewGuid();
            await router.ExecuteAsync(Requests.Code(runId), CancellationToken.None);
            ExecutionReport second = await router.ExecuteAsync(
                Requests.Code(runId, code: Requests.TrivialCode.Replace("router test", "different work")), CancellationToken.None);

            Assert.Equal(SkillErrorCodes.InvalidRequest, second.ErrorCode);
            Assert.Contains(runId.ToString(), second.ErrorDetail);
        }
    }

    /// <summary>截止时间是调用方的耐心,不是要做的事。把它算进摘要,幂等就永远失效。</summary>
    [Fact]
    public void RequestDigest_IgnoresDeadline()
    {
        Guid runId = Guid.NewGuid();
        SkillRunRequest early = Requests.Code(runId, deadlineSeconds: 30);
        SkillRunRequest late = Requests.Code(runId, deadlineSeconds: 300);

        Assert.Equal(RouterRequestDigest.Of(early), RouterRequestDigest.Of(late));
    }

    [Fact]
    public void RequestDigest_SeparatesEveryIdentityField()
    {
        Guid runId = Guid.NewGuid();
        string baseline = RouterRequestDigest.Of(Requests.Code(runId));

        Assert.NotEqual(baseline, RouterRequestDigest.Of(Requests.Code(runId, code: Requests.TrivialCode.Replace("router test", "different work"))));
        Assert.NotEqual(baseline, RouterRequestDigest.Of(Requests.Code()));

        SkillRunRequest otherLanguage = Requests.Code(runId);
        otherLanguage.LangInCN = false;
        Assert.NotEqual(baseline, RouterRequestDigest.Of(otherLanguage));

        SkillRunRequest otherTarget = Requests.Code(runId);
        otherTarget.Target = new SkillRunTargetSelector { Kind = TargetKind.Grasshopper };
        Assert.NotEqual(baseline, RouterRequestDigest.Of(otherTarget));
    }

    [Fact]
    public void RequestDigest_SeparatesTargetHandlesCarriedByTargetRef()
    {
        Gen.Guid.Sample(random =>
        {
            Guid runId = Guid.NewGuid();
            string firstSession = random.ToString("N");
            string secondSession = (firstSession[0] == '0' ? "1" : "0") + firstSession[1..];
            SkillRunRequest first = Requests.Code(runId);
            SkillRunRequest second = Requests.Code(runId);
            first.TargetRef = TargetHandle.Create(
                TargetKind.Rhino, Requests.HostInstance, Guid.Empty, Guid.Empty,
                new AiMo.Common.Session.ControlSessionId(firstSession)).Format();
            second.TargetRef = TargetHandle.Create(
                TargetKind.Rhino, Requests.HostInstance, Guid.Empty, Guid.Empty,
                new AiMo.Common.Session.ControlSessionId(secondSession)).Format();

            Assert.NotEqual(RouterRequestDigest.Of(first), RouterRequestDigest.Of(second));
        }, iter: 300);
    }

    [Fact]
    public async Task ActiveLimitOverflow_IsRouterBusy_NotAQueue()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build(maxActiveRuns: 1);
        using (router)
        {
            var block = new TaskCompletionSource();
            host.Execute = async (request, _) =>
            {
                await block.Task;
                return ExecutionReport.Succeeded(request.RunId);
            };

            Task<ExecutionReport> first = router.ExecuteAsync(Requests.Code(), CancellationToken.None);
            while (router.Registry.ActiveCount == 0) await Task.Delay(5);

            ExecutionReport overflow = await router.ExecuteAsync(Requests.Code(), CancellationToken.None);
            Assert.Equal(SkillErrorCodes.RouterBusy, overflow.ErrorCode);

            block.SetResult();
            Assert.True((await first).Success);
        }
    }

    [Fact]
    public async Task ShuttingDownRouter_RefusesNewWork()
    {
        (RouterExecutionService router, _, _) = Build();
        using (router)
        {
            await router.ShutdownAsync(TimeSpan.FromSeconds(1));

            ExecutionReport report = await router.ExecuteAsync(Requests.Code(), CancellationToken.None);
            Assert.Equal(SkillErrorCodes.RouterStopping, report.ErrorCode);
        }
    }

    /// <summary>关停要**排空**在飞 run,而不是取消它们。已受理的运行有权跑完。</summary>
    [Fact]
    public async Task Shutdown_DrainsInFlightRuns()
    {
        (RouterExecutionService router, FakeHostTransport host, _) = Build();
        using (router)
        {
            var block = new TaskCompletionSource();
            host.Execute = async (request, _) =>
            {
                await block.Task;
                return ExecutionReport.Succeeded(request.RunId);
            };

            Task<ExecutionReport> run = router.ExecuteAsync(Requests.Code(), CancellationToken.None);
            while (router.Registry.ActiveCount == 0) await Task.Delay(5);

            Task shutdown = router.ShutdownAsync(TimeSpan.FromSeconds(10));
            Assert.False(shutdown.IsCompleted, "shutdown finished before the in-flight run did");

            block.SetResult();
            await shutdown;
            Assert.True((await run).Success);
        }
    }

    [Fact]
    public async Task GetRun_ReturnsTerminalAfterCompletion_AndNullForUnknown()
    {
        (RouterExecutionService router, _, _) = Build();
        using (router)
        {
            SkillRunRequest request = Requests.Code();
            await router.ExecuteAsync(request, CancellationToken.None);

            RouterRunModel? model = router.GetRun(request.RunId);
            Assert.NotNull(model);
            Assert.Equal(RouterRunState.Terminal, model!.State);
            Assert.True(model.Report!.Success);

            Assert.Null(router.GetRun(Guid.NewGuid()));
        }
    }

    [Fact]
    public void CancelRun_DistinguishesUnknownFromTerminal()
    {
        (RouterExecutionService router, _, _) = Build();
        using (router)
        {
            Assert.Equal(CancelRunOutcome.NotFound, router.CancelRun(Guid.NewGuid()));
        }
    }

    [Fact]
    public async Task Status_ReportsBoundedCounters()
    {
        (RouterExecutionService router, _, _) = Build();
        using (router)
        {
            await router.ExecuteAsync(Requests.Code(), CancellationToken.None);

            RouterHealth health = router.GetStatus();
            Assert.Equal(RouterLifecycleState.Listening, health.State);
            Assert.Equal(0, health.ActiveRuns);
            Assert.Equal(1, health.TerminalRuns);
            Assert.Equal(16, health.MaxActiveRuns);
        }
    }
}
