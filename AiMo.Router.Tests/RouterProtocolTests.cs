// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text;
using AiMo.Common.Execution;
using AiMo.Common.Router;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Router.Tests.Support;
using CsCheck;
using Newtonsoft.Json.Linq;

namespace AiMo.Router.Tests;

/// <summary>
/// 第一跳协议(task 6.7 / 6.9 / 6.12)。
///
/// 分帧与序列化都是**复用**第二跳的那一份,所以这里测的是「复用有没有真的成立」:
/// 两套写法必然长歪,而长歪的那一侧会安静地接受本该拒绝的帧。
/// </summary>
public class RouterProtocolTests
{
    static readonly DateTimeOffset Now = new(2026, 7, 27, 12, 0, 0, TimeSpan.Zero);

    static RouterRequestFrame Execute(SkillRunRequest run) => new()
    {
        V = RouterControlPipeProtocol.Version,
        Verb = RouterControlPipeProtocol.ExecuteVerb,
        RequestId = Guid.NewGuid(),
        Execute = new RouterExecuteRequest { Run = run },
    };

    /// <summary>
    /// 已过期的请求仍要留出排空余量,**不能只给 1 毫秒**。
    ///
    /// 这条钉的是一个真实漂移:远程链路那份预算算法把过期兜底写成
    /// <c>TimeSpan.FromMilliseconds(1)</c>,命名管道那份给的是 <c>DrainMargin</c>(5 秒)。
    /// 后果是同一个迟到的请求在远程侧几乎注定被报成链路失败 —— 而它其实只是晚了,
    /// 宿主完全可能马上就把终态交出来。
    /// </summary>
    [Fact]
    public void ExpiredRequest_StillGetsTheDrainMargin()
    {
        RouterRequestFrame frame = Execute(new SkillRunRequest { DeadlineUtc = Now - TimeSpan.FromMinutes(1) });

        Assert.Equal(RouterControlPipeProtocol.DrainMargin, RouterControlPipeProtocol.BudgetFor(frame, () => Now));
    }

    /// <summary>未过期的请求 = 剩余时间 + 排空余量。少了那段余量,慢请求会在终态到达前被判死。</summary>
    [Fact]
    public void PendingRequest_GetsRemainingTimePlusTheDrainMargin()
    {
        RouterRequestFrame frame = Execute(new SkillRunRequest { DeadlineUtc = Now + TimeSpan.FromSeconds(30) });

        Assert.Equal(
            TimeSpan.FromSeconds(30) + RouterControlPipeProtocol.DrainMargin,
            RouterControlPipeProtocol.BudgetFor(frame, () => Now));
    }

    /// <summary>没有截止时间的动词(Status/ListInstances 等)落到上界,而不是落到零。</summary>
    [Fact]
    public void RequestWithoutDeadline_FallsBackToTheHorizon()
    {
        var frame = new RouterRequestFrame
        {
            V = RouterControlPipeProtocol.Version,
            Verb = RouterControlPipeProtocol.StatusVerb,
            RequestId = Guid.NewGuid(),
        };

        Assert.Equal(RouterControlPipeProtocol.MaxDeadlineHorizon, RouterControlPipeProtocol.BudgetFor(frame, () => Now));
    }

    [Fact]
    public void VerbSetStaysSmall_AndHostFacingVerbsAreNotInIt()
    {
        Assert.Equal(
            // 加动词是一次**决策**,不是顺手的事:这条断言故意写死,好让每一次扩表都必须来这里承认一遍。
            // DescribeCapabilities 是第七个 —— router 自己那份目录需要一个发现面,
            // 而插件侧的 describe_capabilities 操作跨不了进程(CapabilityRegistry 是进程内静态的)。
            // Sequence 是第八个 —— 它承担的是 harness 侧循环**结构上做不到**的事:
            // 断线后仍跑完、一次 lease 覆盖 N 步、跨公网时 N 次 RTT 压成 1 次。
            // 「省往返」单独不足以换一个动词,前两条才是(design DEC-6)。
            // DescribeLane is the ninth (host-integration 12.1 / audit I3): a lane's schemas must be readable without a
            // document target, which the Rhino-registered describe_capabilities operation structurally cannot offer
            // (on a GH session it is OperationNotFound). It forwards to one named instance and never aggregates.
            new[]
            {
                "CancelRun", "Compose", "DescribeCapabilities", "DescribeLane", "Execute", "GetRun", "ListInstances",
                "Sequence", "Status",
            },
            RouterControlPipeProtocol.KnownVerbs.OrderBy(x => x, StringComparer.Ordinal).ToArray());

        Assert.DoesNotContain(ControlPipeProtocol.CreateSessionVerb, RouterControlPipeProtocol.KnownVerbs);
        Assert.DoesNotContain(ControlPipeProtocol.ResumeSessionVerb, RouterControlPipeProtocol.KnownVerbs);
        Assert.True(RouterControlPipeProtocol.IsHostOnlyVerb(ControlPipeProtocol.CreateSessionVerb));
    }

    [Theory]
    [InlineData("not json at all")]
    [InlineData("[]")]
    [InlineData("{\"v\":1,\"verb\":\"Execute\"}")]
    [InlineData("{\"v\":3,\"verb\":\"Execute\",\"verb\":\"Status\"}")]
    [InlineData("{\"v\":3,\"verb\":\"Execute\",\"unknownField\":1}")]
    [InlineData("{/*comment*/\"v\":3,\"verb\":\"Status\"}")]
    public void MalformedOrNonV2Frames_AreRejected(string raw)
    {
        Assert.False(RouterControlPipeProtocol.TryParseRequest(raw, out _));
    }

    [Fact]
    public void RunIdIsRequired()
    {
        SkillRunRequest run = Requests.Code();
        run.RunId = Guid.Empty;

        Assert.False(RouterControlPipeProtocol.ValidateExecute(run, Now, out string code, out _));
        Assert.Equal(SkillErrorCodes.InvalidRequest, code);
    }

    /// <summary>
    /// 截止时间必须存在且有上界。没有它,一次卡住的运行会永久占住一个活跃名额 ——
    /// 而活跃名额只有 16 个,几次这样的请求就足以让整个 router 对外表现为"挂了"。
    /// </summary>
    [Fact]
    public void DeadlineMustExist_BeInTheFuture_AndBeBounded()
    {
        SkillRunRequest missing = Requests.Code();
        missing.DeadlineUtc = default;
        Assert.False(RouterControlPipeProtocol.ValidateExecute(missing, Now, out _, out _));

        SkillRunRequest past = Requests.Code();
        past.DeadlineUtc = Now.AddSeconds(-1);
        Assert.False(RouterControlPipeProtocol.ValidateExecute(past, Now, out string expiredCode, out _));
        Assert.Equal(SkillErrorCodes.RequestExpired, expiredCode);

        SkillRunRequest tooFar = Requests.Code();
        tooFar.DeadlineUtc = Now + RouterControlPipeProtocol.MaxDeadlineHorizon + TimeSpan.FromSeconds(1);
        Assert.False(RouterControlPipeProtocol.ValidateExecute(tooFar, Now, out _, out _));

        SkillRunRequest fine = Requests.Code();
        fine.DeadlineUtc = Now.AddMinutes(1);
        Assert.True(RouterControlPipeProtocol.ValidateExecute(fine, Now, out _, out _));
    }

    [Fact]
    public void OversizedPayloads_AreRejected()
    {
        SkillRunRequest run = Requests.Code();
        run.DeadlineUtc = Now.AddMinutes(1);
        run.FullCode = new string('x', RouterControlPipeProtocol.MaxPayloadBytes + 1);

        Assert.False(RouterControlPipeProtocol.ValidateExecute(run, Now, out _, out string detail));
        Assert.Contains("FullCode", detail);
    }

    /// <summary>参数是自由 JSON,它的上限必须按**编码后**的字节数算,不是按属性个数。</summary>
    [Fact]
    public void OversizedParameters_AreRejected()
    {
        SkillRunRequest run = Requests.Operation("get_document_summary");
        run.DeadlineUtc = Now.AddMinutes(1);
        run.Parameters = new JObject { ["blob"] = new string('y', RouterControlPipeProtocol.MaxPayloadBytes) };

        Assert.False(RouterControlPipeProtocol.ValidateExecute(run, Now, out _, out string detail));
        Assert.Contains("Parameters", detail);
    }

    [Fact]
    public void ExecuteFrame_RoundTripsEveryFieldItCarries()
    {
        SkillRunRequest run = Requests.Code();
        run.AgentId = "agent-7";
        run.ConversationId = "conv-9";
        run.LangInCN = false;
        run.ExpectedGeneration = 31;
        run.Target = new SkillRunTargetSelector
        {
            Kind = TargetKind.Grasshopper,
            DocumentId = Guid.NewGuid(),
            InstanceId = Guid.NewGuid(),
            DocumentName = "canvas.gh",
        };

        RouterRequestFrame frame = Execute(run);
        Assert.True(RouterControlPipeProtocol.TryParseRequest(
            RouterControlPipeProtocol.Serialize(frame), out RouterRequestFrame back));

        Assert.Equal(frame.RequestId, back.RequestId);
        SkillRunRequest restored = back.Execute!.Run!;
        Assert.Equal(run.RunId, restored.RunId);
        Assert.Equal(run.FullCode, restored.FullCode);
        Assert.Equal(run.AgentId, restored.AgentId);
        Assert.Equal(run.ConversationId, restored.ConversationId);
        Assert.Equal(run.LangInCN, restored.LangInCN);
        Assert.Equal(run.ExpectedGeneration, restored.ExpectedGeneration);
        Assert.Equal(run.Target.Kind, restored.Target.Kind);
        Assert.Equal(run.Target.InstanceId, restored.Target.InstanceId);
        Assert.Equal(run.Target.DocumentName, restored.Target.DocumentName);
    }

    /// <summary>发现响应保留每份文档的未保存三态，JSON 键名与 FilePath 一致为 Modified。</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    [InlineData(null)]
    public void InstancesResponse_RoundTripsOptionalModified(bool? modified)
    {
        var document = new HostDocumentDescriptor
        {
            DocumentId = Guid.NewGuid(),
            FilePath = @"C:\Projects\model.3dm",
            TargetGeneration = 7,
            Modified = modified,
        };
        var instance = new HostInstanceDescriptor
        {
            HostInstanceId = Guid.NewGuid(),
            Kind = ControlTarget.Rhino,
            State = HostInstanceState.Ready,
            Documents = new() { document },
        };
        RouterResponseFrame frame = RouterControlPipeProtocol.Instances(Guid.NewGuid(), new() { instance });

        string json = RouterControlPipeProtocol.Serialize(frame);
        JObject wire = (JObject)JObject.Parse(json)["Instances"]![0]!["Documents"]![0]!;
        Assert.Null(wire.Property("modified"));
        if (modified.HasValue)
        {
            Assert.Equal(JTokenType.Boolean, wire["Modified"]!.Type);
            Assert.Equal(modified.Value, wire["Modified"]!.Value<bool>());
        }
        else
        {
            Assert.Null(wire.Property("Modified"));
        }

        Assert.True(RouterControlPipeProtocol.TryParseResponse(json, out RouterResponseFrame back));
        HostDocumentDescriptor restored = Assert.Single(Assert.Single(back.Instances!).Documents);
        Assert.Equal(document.DocumentId, restored.DocumentId);
        Assert.Equal(document.FilePath, restored.FilePath);
        Assert.Equal(modified, restored.Modified);
        Assert.Equal(7, restored.TargetGeneration);
        Assert.Equal(json, RouterControlPipeProtocol.Serialize(back));
    }

    [Fact]
    public void ResponseFrame_RoundTripsTheTerminalReport()
    {
        ExecutionReport report = ExecutionReport.Fault(
            Guid.NewGuid(), ExecutionStatus.Failed, SkillErrorCodes.HostTerminated, "host is gone");
        report.CompileDiagnostics = new[] { "[CS1002] Line 1: ; expected" };
        report.Prints = new[] { "hello" };

        RouterResponseFrame frame = RouterControlPipeProtocol.Result(Guid.NewGuid(), report);
        Assert.True(RouterControlPipeProtocol.TryParseResponse(
            RouterControlPipeProtocol.Serialize(frame), out RouterResponseFrame back));

        Assert.Equal(RouterResponseKind.Result, back.Kind);
        Assert.Equal(frame.RequestId, back.RequestId);
        Assert.Equal(SkillErrorCodes.HostTerminated, back.Code);
        Assert.Equal(report.RunId, back.Execution!.RunId);
        Assert.False(back.Execution.Success);
        Assert.Equal(report.CompileDiagnostics, back.Execution.CompileDiagnostics);
        Assert.Equal(report.Prints, back.Execution.Prints);
    }

    /// <summary>
    /// PBT(task 6.12):随机合法帧,序列化后**按任意字节边界切块**再读回来。
    ///
    /// 切块是重点:管道是字节流,一帧到不齐是常态而非异常。按行读的实现在小载荷下从不暴露,
    /// 一遇到几 MB 的 base64 就会在半帧处解析失败 —— 而那正好是最难复现的那一类。
    /// </summary>
    [Fact]
    public void FramesSurviveArbitraryChunkBoundaries() =>
        Gen.Select(Gen.Int[0, 4096], Gen.Int[1, 64]).Sample(pair =>
        {
            (int codeLength, int chunkSize) = pair;

            SkillRunRequest run = Requests.Code(code: new string('z', codeLength));
            RouterRequestFrame frame = Execute(run);
            string payload = RouterControlPipeProtocol.Serialize(frame);

            using var buffer = new MemoryStream();
            PipeFraming.Write(buffer, payload);
            using var chunked = new ChunkedStream(buffer.ToArray(), chunkSize);

            string? received = PipeFraming.ReadAsync(chunked, CancellationToken.None).GetAwaiter().GetResult();

            Assert.NotNull(received);
            Assert.True(RouterControlPipeProtocol.TryParseRequest(received!, out RouterRequestFrame back));
            Assert.Equal(frame.RequestId, back.RequestId);
            Assert.Equal(run.RunId, back.Execute!.Run!.RunId);
            Assert.Equal(run.FullCode, back.Execute.Run.FullCode);
        }, iter: 200);

    /// <summary>
    /// 大帧走同一条路。分帧上限是 16 MiB,而正是几 MB 的 base64 载荷曾经把「按行读」的实现打穿 ——
    /// 小载荷下它从不暴露,一遇到大帧就在半帧处解析失败。这一条单独跑一次大的,
    /// 不放进上面的 PBT:200 轮 × 数 MiB 会让整个测试套变成一次磁盘练习。
    /// </summary>
    [Fact]
    public void MultiMegabyteFrameSurvivesChunkedReads()
    {
        ExecutionReport report = ExecutionReport.Succeeded(Guid.NewGuid());
        report.Prints = new[] { new string('p', 2 * 1024 * 1024) };

        string payload = RouterControlPipeProtocol.Serialize(
            RouterControlPipeProtocol.Result(Guid.NewGuid(), report));
        Assert.True(Encoding.UTF8.GetByteCount(payload) > 2 * 1024 * 1024);

        using var buffer = new MemoryStream();
        PipeFraming.Write(buffer, payload);
        using var chunked = new ChunkedStream(buffer.ToArray(), 6151);   // 刻意不是 2 的幂

        string? received = PipeFraming.ReadAsync(chunked, CancellationToken.None).GetAwaiter().GetResult();

        Assert.True(RouterControlPipeProtocol.TryParseResponse(received!, out RouterResponseFrame back));
        Assert.Equal(report.Prints[0], back.Execution!.Prints[0]);
    }

    /// <summary>半帧必须是错误,不能被当成"读完了" —— 后者会把截断的请求当成合法的空请求。</summary>
    [Fact]
    public void TruncatedFrame_IsAnError_NotAnEmptyRead()
    {
        using var buffer = new MemoryStream();
        PipeFraming.Write(buffer, RouterControlPipeProtocol.Serialize(Execute(Requests.Code())));
        byte[] truncated = buffer.ToArray()[..(int)(buffer.Length / 2)];

        using var chunked = new ChunkedStream(truncated, 7);
        Assert.ThrowsAny<Exception>(() =>
            PipeFraming.ReadAsync(chunked, CancellationToken.None).GetAwaiter().GetResult());
    }

    /// <summary>每次最多交出 <c>chunk</c> 个字节 —— 模拟真实管道的部分读。</summary>
    sealed class ChunkedStream : Stream
    {
        readonly byte[] payload;
        readonly int chunk;
        int position;

        public ChunkedStream(byte[] payload, int chunk)
        {
            this.payload = payload;
            this.chunk = Math.Max(1, chunk);
        }

        public override int Read(byte[] buffer, int offset, int count)
        {
            int available = Math.Min(Math.Min(chunk, count), payload.Length - position);
            if (available <= 0) return 0;
            Buffer.BlockCopy(payload, position, buffer, offset, available);
            position += available;
            return available;
        }

        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default)
        {
            int available = Math.Min(Math.Min(chunk, buffer.Length), payload.Length - position);
            if (available <= 0) return ValueTask.FromResult(0);
            payload.AsSpan(position, available).CopyTo(buffer.Span);
            position += available;
            return ValueTask.FromResult(available);
        }

        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken) =>
            Task.FromResult(Read(buffer, offset, count));

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => payload.Length;
        public override long Position { get => position; set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }

    [Fact]
    public void FrameSizeLimitMatchesTheSecondHop()
    {
        Assert.Equal(16 * 1024 * 1024, PipeFraming.MaxFrameBytes);
        Assert.True(RouterControlPipeProtocol.MaxPayloadBytes < PipeFraming.MaxFrameBytes,
            "payload budget must leave room for the envelope");
        Assert.Equal(4 * 1024 * 1024, RouterControlPipeProtocol.MaxPayloadBytes);
    }

    [Fact]
    public void RouterPipeName_ComesFromTheSameSingleSource()
    {
        string name = ControlPipeNames.Router("someone");
        Assert.Equal("AimoPipe_Router_" + ControlPipeNames.ComputeUserScope("someone"), name);
        Assert.NotEqual(ControlPipeNames.InstancePrefix(ControlTarget.Rhino, "someone"), name);
        Assert.NotEqual(ControlPipeNames.InstancePrefix(ControlTarget.Grasshopper, "someone"), name);
        // router 端点绝不能撞进宿主实例的前缀域里,否则发现会把 router 自己列成一个宿主。
        Assert.False(name.StartsWith(ControlPipeNames.InstancePrefix(ControlTarget.Rhino, "someone"), StringComparison.Ordinal));
    }

    [Fact]
    public void Utf8PayloadLimit_CountsBytesNotChars()
    {
        // 一个中文字符 3 字节。按字符数设限的实现会让三倍大的载荷溜过去。
        string text = new string('中', RouterControlPipeProtocol.MaxPayloadBytes / 3 + 1);
        Assert.True(Encoding.UTF8.GetByteCount(text) > RouterControlPipeProtocol.MaxPayloadBytes);

        SkillRunRequest run = Requests.Code(code: text);
        run.DeadlineUtc = Now.AddMinutes(1);
        Assert.False(RouterControlPipeProtocol.ValidateExecute(run, Now, out _, out _));
    }
}
