// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Capture;
using AiMo.Common.Transport;
using AiMo.TestSupport;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Tests;

public class RealisticHostCaptureTests
{
    static JObject Input() => ControlJson.Deserialize<JObject>(File.ReadAllText(
        RepoLayout.PathOf(RepoProject.ContractsTests, "Fixtures", "host-capture-realistic.json")))!;

    static JObject Build(JObject input, int width = 0, int height = 0) => CaptureRecordBuilder.Build(
        (JObject)input["Document"]!, (JObject)input["Viewport"]!, (JObject)input["Selection"]!, (JArray)input["Details"]!,
        "8.31", "1.0.0", "Millimeters", Guid.Parse("33333333-2222-4333-8444-555555555555"), "command",
        "2026-10-20T08:00:00Z", width, height, 0);

    [Fact]
    public void PascalCaseNullsAndWideViewportMatchContractFixture()
    {
        var actual = Build(Input());
        var expected = ControlJson.Deserialize<JObject>(File.ReadAllText(Path.Combine(RepoLayout.Root,
            "packages/contracts/fixtures/view-capture/v2-rhino-realistic.json")))!;
        Assert.True(JToken.DeepEquals(expected, actual), actual.ToString());
        Assert.DoesNotContain(actual.Descendants(), token => token.Type == JTokenType.Null);
        Assert.Equal(4096, (int)actual["size"]!["width"]!);
        Assert.Equal(2304, (int)actual["size"]!["height"]!);
        Assert.Equal("", (string?)actual["selection"]!["objects"]![0]!["name"]);
        Assert.Null(actual["selection"]!["objects"]![1]!["bbox"]);
    }

    [Theory]
    [InlineData(1280, 720)]
    [InlineData(1, 1)]
    [InlineData(4096, 2304)]
    public void ImageSizeIsActualAndScreenBoxesUseOriginalViewportPixels(int width, int height)
    {
        var actual = Build(Input(), width, height);
        Assert.Equal(width, (int)actual["size"]!["width"]!);
        Assert.Equal(height, (int)actual["size"]!["height"]!);
        var box = actual["selection"]!["objects"]![0]!["screenBox"]!;
        Assert.Equal(.25, (double)box["x"]!);
        Assert.Equal(.25, (double)box["y"]!);
        Assert.Equal(.5, (double)box["w"]!);
        Assert.Equal(.5, (double)box["h"]!);
    }

    [Theory]
    [InlineData(0, 0, 1, 1)]
    [InlineData(2880, 5120, 2304, 4096)]
    [InlineData(100000, 1, 4096, 1)]
    public void MissingImageSizeIsBoundedWithAspectAndMinimumOne(int width, int height, int expectedWidth, int expectedHeight)
    {
        var input = Input(); input["Viewport"]!["Width"] = width; input["Viewport"]!["Height"] = height;
        var actual = Build(input);
        Assert.Equal(expectedWidth, (int)actual["size"]!["width"]!);
        Assert.Equal(expectedHeight, (int)actual["size"]!["height"]!);
    }

    [Theory]
    [InlineData("Projection", "view_capture_projection_invalid")]
    [InlineData("CameraLocation", "view_capture_camera_invalid")]
    [InlineData("CameraUp", "view_capture_camera_invalid")]
    public void MissingRequiredViewFactsHaveSpecificErrors(string property, string code)
    {
        var input = Input(); input["Viewport"]![property] = null;
        Assert.Equal(code, Assert.Throws<InvalidOperationException>(() => Build(input)).Message);
    }

    [Fact]
    public void OversizedActualImageIsNotSilentlyMisreportedAsSmaller()
    {
        Assert.Equal("frame_too_large", Assert.Throws<InvalidOperationException>(() => Build(Input(), 5120, 2880)).Message);
    }
}
