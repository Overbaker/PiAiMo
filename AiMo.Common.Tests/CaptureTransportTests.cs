// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Capture;
using AiMo.Common.Transport;
using AiMo.TestSupport;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Tests;

public class CaptureTransportTests
{
    static CaptureFrame Frame() => new() { Record = ControlJson.Deserialize<JObject>(File.ReadAllText(Path.Combine(
        RepoLayout.Root, "packages/contracts/fixtures/view-capture/v2-rhino-realistic.json")))! };

    [Fact]
    public async Task EverySpoolExceptionBecomesAnExplainedResult()
    {
        foreach (var error in new Exception[] { new DirectoryNotFoundException("missing parent"),
            new UnauthorizedAccessException("denied"), new IOException("disk full"),
            new InvalidOperationException("capture_spool_full"), new ArgumentException("bad path") })
        {
            var result = await CaptureTransport.SendCoreAsync(Frame(), true,
                _ => Task.FromException<CaptureFrameReply>(new IOException("pipe closed")), (_, _) => throw error);
            Assert.False(result.Ok);
            Assert.Equal("capture_spool_failed", result.Code);
            Assert.Contains(error.GetType().Name + ": " + error.Message, result.Detail);
        }
    }

    [Fact]
    public async Task MissingSpoolDirectoryIsCreatedAndFrameIsPublishedBeforeQueuedMessage()
    {
        var directory = Path.Combine(Path.GetTempPath(), "aimo-capture-" + Guid.NewGuid(), "capture-spool");
        try
        {
            var frame = Frame();
            var result = await CaptureTransport.SendCoreAsync(frame, true,
                _ => Task.FromException<CaptureFrameReply>(new TimeoutException("connect timeout")),
                (id, wire) => CaptureSpool.Write(directory, id, wire));
            Assert.Equal("connector_not_running", result.Code);
            Assert.Equal(ControlJson.Serialize(frame) + "\n", File.ReadAllText(Assert.Single(Directory.GetFiles(directory, "*.json"))));
            Assert.Empty(Directory.GetFiles(directory, "*.tmp"));
            if (!OperatingSystem.IsWindows()) Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute,
                File.GetUnixFileMode(directory));
        }
        finally { if (Directory.Exists(Path.GetDirectoryName(directory))) Directory.Delete(Path.GetDirectoryName(directory)!, true); }
    }

    [Fact]
    public async Task ClipboardOfflineDoesNotClaimToHaveQueuedOrWriteSpool()
    {
        bool spooled = false;
        var result = await CaptureTransport.SendCoreAsync(Frame(), false,
            _ => Task.FromException<CaptureFrameReply>(new OperationCanceledException("deadline")), (_, _) => spooled = true);
        Assert.Equal("clipboard_offline", result.Code);
        Assert.False(spooled);
    }

    [Fact]
    public async Task NonIoAndSerializationErrorsNeverFaultTransportTask()
    {
        var result = await CaptureTransport.SendCoreAsync(Frame(), true,
            _ => Task.FromException<CaptureFrameReply>(new InvalidOperationException("broken bridge")),
            (_, _) => throw new Exception("must not spool"));
        Assert.Equal("unexpected", result.Code);
        Assert.Equal("InvalidOperationException: broken bridge", result.Detail);
        var invalid = await CaptureTransport.SendCoreAsync(null!, true,
            _ => throw new Exception("must not exchange"), (_, _) => throw new Exception("must not spool"));
        Assert.Equal("unexpected", invalid.Code);
    }

    [Fact]
    public async Task ConnectorRejectionKeepsItsContractPath()
    {
        var reply = new CaptureFrameReply { Code = "record_invalid", Detail = "/selection/objects/0/name must be string" };
        var result = await CaptureTransport.SendCoreAsync(Frame(), true, _ => Task.FromResult(reply),
            (_, _) => throw new Exception("rejected frames must not spool"));
        Assert.Equal(reply.Detail, result.Detail);
        foreach (bool chinese in new[] { false, true })
        {
            var message = HostCaptureText.Format(result.Code!, chinese, result.Detail);
            Assert.Contains("record_invalid: /selection/objects/0/name must be string", message);
            Assert.Contains(chinese ? "捕捉记录无效" : "Capture record is invalid", message);
        }
    }

    [Theory]
    [InlineData("record_invalid")]
    [InlineData("connector_unpaired")]
    [InlineData("capture_spool_failed")]
    [InlineData("view_capture_no_viewport")]
    [InlineData("view_capture_page_viewport")]
    [InlineData("view_capture_camera_invalid")]
    [InlineData("view_capture_projection_invalid")]
    [InlineData("unexpected")]
    public void FailureKeysHaveSpecificCopyInBothLanguages(string code)
    {
        foreach (bool chinese in new[] { false, true })
        {
            Assert.NotEqual(HostCaptureText.Get("failed", chinese), HostCaptureText.Get(code, chinese));
            Assert.Contains(code, HostCaptureText.Format(code, chinese));
        }
    }

    [Fact]
    public void UnexpectedErrorsAndUnknownReplyCodesRemainDiagnosableAndBounded()
    {
        var message = HostCaptureText.FromException(new ArgumentException("bad input\r\n" + new string('x', 1000)), true);
        Assert.Contains("unexpected: ArgumentException: bad input", message);
        Assert.DoesNotContain('\n', message);
        Assert.True(message.Length < 400);
        Assert.Contains("future_reply_code", HostCaptureText.Format("future_reply_code", false));
        Assert.Contains("view_capture_no_viewport", HostCaptureText.FromException(new InvalidOperationException("view_capture_no_viewport"), true));
        Assert.Contains("view_capture_camera_invalid", HostCaptureText.FromException(
            new System.Reflection.TargetInvocationException(new InvalidOperationException("view_capture_camera_invalid")), true));
    }
}
