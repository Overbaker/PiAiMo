// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Execution;
using AiMo.Router.Core;
using AiMo.Router.Core.Abstractions;
using AiMo.Router.Tests.Support;

namespace AiMo.Router.Tests;

/// <summary>
/// 宿主故障必须互相可区分(task 4.8 / 10.8)。
///
/// 这些断言存在的理由是一个真实的误导:宿主在执行途中消失,链路上抛出的是「会话管道在终态之前关闭」,
/// 一路冒到通用 catch,最后以 <c>ResponseWriteFailed</c>(报告写入失败)收场 —— 而磁盘完全正常。
/// </summary>
public class HostFaultTests
{
    static (RouterExecutionService Router, FakeHostTransport Host) Build()
    {
        var host = new FakeHostTransport();
        var router = new RouterExecutionService(host, new FakeScriptCompiler(), timeouts: TestTimeouts.Fast);
        router.Lifecycle.TryBeginListening();
        return (router, host);
    }

    [Theory]
    [InlineData(HostReachability.Absent, SkillErrorCodes.HostTerminated)]
    [InlineData(HostReachability.Unresponsive, SkillErrorCodes.HostUnresponsive)]
    [InlineData(HostReachability.Responsive, SkillErrorCodes.HostSessionLost)]
    public void BrokenSession_MapsToTheReachabilityWeActuallyObserved(
        HostReachability reachability, string expected)
    {
        HostFault fault = HostFaultTranslator.ForBrokenSession(
            reachability, new IOException("Session pipe closed before a terminal frame arrived."));

        Assert.Equal(expected, fault.Code);
        Assert.NotEqual(SkillErrorCodes.ResponseWriteFailed, fault.Code);
    }

    /// <summary>宿主健在却发来看不懂的帧 —— 那是协议问题,不是连接问题。</summary>
    [Fact]
    public void MalformedFrameFromAHealthyHost_IsAProtocolViolation()
    {
        HostFault fault = HostFaultTranslator.ForBrokenSession(
            HostReachability.Responsive, new InvalidDataException("Malformed session pipe frame."));

        Assert.Equal(SkillErrorCodes.HostProtocolViolation, fault.Code);
    }

    /// <summary>宿主已经给了稳定码就原样保留 —— 不转写成自然语言,也不降级成通用失败。</summary>
    [Fact]
    public void StableCodeFromTheHost_SurvivesUntouched()
    {
        HostFault fault = HostFaultTranslator.ForSessionSetup(
            new HostFaultException(SkillErrorCodes.TargetAiMoGHBusy, "component is running"));

        Assert.Equal(SkillErrorCodes.TargetAiMoGHBusy, fault.Code);
        Assert.Equal("component is running", fault.Detail);
    }

    [Fact]
    public void FourHostFailureModesAreFourDistinctCodes()
    {
        string[] codes =
        {
            HostFaultTranslator.ForBrokenSession(HostReachability.Absent, new IOException("x")).Code,
            HostFaultTranslator.ForBrokenSession(HostReachability.Unresponsive, new IOException("x")).Code,
            HostFaultTranslator.ForBrokenSession(HostReachability.Responsive, new IOException("x")).Code,
            HostFaultTranslator.ForSessionSetup(new IOException("never connected")).Code,
        };

        Assert.Equal(codes.Length, codes.Distinct(StringComparer.Ordinal).Count());
    }

    /// <summary>会话在执行途中断掉,而宿主进程已经不在了 —— 报告必须说宿主没了,不能说磁盘写失败。</summary>
    [Fact]
    public async Task HostVanishingMidRun_ReportsHostTerminated()
    {
        (RouterExecutionService router, FakeHostTransport host) = Build();
        using (router)
        {
            host.Reachability = HostReachability.Absent;
            host.Execute = (_, _) => throw new IOException("Session pipe closed before a terminal frame arrived.");

            ExecutionReport report = await router.ExecuteAsync(Requests.Code(), CancellationToken.None);

            Assert.Equal(SkillErrorCodes.HostTerminated, report.ErrorCode);
            Assert.NotEqual(SkillErrorCodes.ResponseWriteFailed, report.ErrorCode);
        }
    }

    /// <summary>建会话就被宿主拒绝:稳定码原样进终态报告。</summary>
    [Fact]
    public async Task HostRefusingTheSession_KeepsItsOwnCode()
    {
        (RouterExecutionService router, FakeHostTransport host) = Build();
        using (router)
        {
            host.OpenSessionThrows = () => new HostFaultException(SkillErrorCodes.NoAiMoGHRegistered, "no component");

            ExecutionReport report = await router.ExecuteAsync(Requests.Code(), CancellationToken.None);

            Assert.Equal(SkillErrorCodes.NoAiMoGHRegistered, report.ErrorCode);
        }
    }

    // —— 超时/取消路径也必须探端点(task 4.5) ——

    /// <summary>
    /// 一次运行以超时收场,而宿主既没自己给终态、也没认领取消。此时「活儿本来就慢」与
    /// 「宿主已经变成砖」在调用方看来是同一个 <c>TimedOut</c> —— 而两者要做的事完全相反。
    /// 判据与会话断开那条路是同一个:**事后再探一次控制端点**。
    /// </summary>
    [Theory]
    [InlineData(HostReachability.Absent, SkillErrorCodes.HostTerminated)]
    [InlineData(HostReachability.Unresponsive, SkillErrorCodes.HostUnresponsive)]
    public void AbandonedRun_MapsToTheReachabilityWeActuallyObserved(
        HostReachability reachability, string expected)
    {
        HostFault? fault = HostFaultTranslator.ForAbandonedRun(reachability);

        Assert.True(fault.HasValue, "端点探不到却不改写,调用方就只能看到一个笼统的 TimedOut");
        Assert.Equal(expected, fault!.Value.Code);
    }

    /// <summary>
    /// 端点应答 ⇒ **不改写**。宿主健在时超时就是真的超时,把它写成 <c>HostUnresponsive</c>
    /// 会让调用方去重启一个根本没坏的宿主。
    /// </summary>
    [Fact]
    public void AbandonedRun_LeavesAHealthyHostAlone()
    {
        Assert.Null(HostFaultTranslator.ForAbandonedRun(HostReachability.Responsive));
    }

    /// <summary>
    /// 端到端:宿主永不返回且控制端点也不应答 ⇒ 终态是 <c>HostUnresponsive</c>,**不是**
    /// <c>ExecutionTimedOut</c>。与 <c>CancellationPropagationTests.DeadlineExpiry_IsTimedOut_NotCancelled</c>
    /// 是同一套装置,只差 <see cref="FakeHostTransport.Reachability"/> 一格 —— 那一格就是判别式本身。
    /// </summary>
    [Fact]
    public async Task WedgedHost_ReportsUnresponsive_NotTimedOut()
    {
        (RouterExecutionService router, FakeHostTransport host) = Build();
        using (router)
        {
            host.Reachability = HostReachability.Unresponsive;
            host.Execute = async (request, _) =>
            {
                await Task.Delay(Timeout.Infinite, CancellationToken.None);
                return ExecutionReport.Succeeded(request.RunId);
            };

            SkillRunRequest request = Requests.Code();
            request.DeadlineUtc = DateTimeOffset.UtcNow.AddSeconds(2);

            ExecutionReport report = await router.ExecuteAsync(request, CancellationToken.None);

            Assert.Equal(SkillErrorCodes.HostUnresponsive, report.ErrorCode);
            Assert.NotEqual(SkillErrorCodes.ExecutionTimedOut, report.ErrorCode);
        }
    }
}
