// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text;
using AiMo.Common.Transport;
using Newtonsoft.Json.Linq;
using AiMo.Common.Capture;
using AiMo.TestSupport;

namespace AiMo.Common.Tests;

public class CaptureFrameTests
{
    private static string Fixture(string name) => File.ReadAllText(Path.Combine(
        RepoLayout.Root, "packages", "contracts", "fixtures", "view-capture", name + ".json")).TrimEnd('\r', '\n');

    [Theory]
    [InlineData("v2-rhino-full")]
    [InlineData("v2-no-image")]
    public void RecordFixtureRetainsEveryByte(string name)
    {
        var bytes = Encoding.UTF8.GetBytes(Fixture(name));
        var record = ControlJson.Deserialize<JObject>(Encoding.UTF8.GetString(bytes))!;
        Assert.Equal(bytes, Encoding.UTF8.GetBytes(ControlJson.Serialize(record)));
        Assert.Equal("aimo/view-capture/v2", (string?)record["schemaVersion"]);
        Assert.Equal(3, ((JArray)record["selection"]!["objects"]!).Count);
    }

    [Theory]
    [InlineData("v2-rhino-full", true)]
    [InlineData("v2-no-image", false)]
    public void PipeAndSpoolFrameRoundTripsWithOptionalImage(string name, bool withImage)
    {
        var record = ControlJson.Deserialize<JObject>(Fixture(name))!;
        record.Remove("imageRef"); // Only cloud storage assigns an artifact reference.
        const string png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=";
        var wire = "{\"kind\":\"capture.push\",\"record\":" + ControlJson.Serialize(record)
            + (withImage ? ",\"imagePngBase64\":\"" + png + "\"" : "") + "}\n";
        var frame = ControlJson.Deserialize<CaptureFrame>(wire)!;
        Assert.Equal("capture.push", frame.Kind);
        Assert.Null(frame.Record["imageRef"]);
        Assert.Equal((string?)record["captureId"], (string?)frame.Record["captureId"]);
        Assert.Equal(withImage ? png : null, frame.ImagePngBase64);
        Assert.Equal(Encoding.UTF8.GetBytes(wire), Encoding.UTF8.GetBytes(ControlJson.Serialize(frame) + "\n"));
    }

    [Theory]
    [InlineData("{\"ok\":true,\"captureId\":\"11111111-2222-4333-8444-555555555555\",\"state\":\"queued\"}")]
    [InlineData("{\"ok\":true,\"captureId\":\"11111111-2222-4333-8444-555555555555\",\"state\":\"sent\"}")]
    [InlineData("{\"ok\":false,\"code\":\"connector_unpaired\"}")]
    [InlineData("{\"ok\":false,\"code\":\"frame_too_large\"}")]
    [InlineData("{\"ok\":false,\"code\":\"record_invalid\"}")]
    [InlineData("{\"ok\":false,\"code\":\"record_invalid\",\"detail\":\"/selection/objects/0/name must be string\"}")]
    public void RepliesMatchTypeScriptWireShape(string wire)
    {
        Assert.Equal(wire, ControlJson.Serialize(ControlJson.Deserialize<CaptureFrameReply>(wire)));
    }
}
