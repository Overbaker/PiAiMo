// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Capture;
using AiMo.Common.Transport;
using AiMo.TestSupport;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Tests;

public class HostCaptureTests
{
    [Fact]
    public void ProjectedCornersAreBoundedClippedAndNormalized()
    {
        var box = ScreenBoxes.Clip(new[] { new ScreenPoint(-20, 30), new ScreenPoint(250, 120), new ScreenPoint(50, 80) }, 200, 100)!;
        Assert.Equal(0, box.X); Assert.Equal(30, box.Y); Assert.Equal(200, box.W); Assert.Equal(70, box.H);
        var normalized = ScreenBoxes.Normalize(box, 200, 100)!;
        Assert.Equal(0, normalized.X); Assert.Equal(.3, normalized.Y); Assert.Equal(1, normalized.W); Assert.Equal(.7, normalized.H);
        Assert.Null(ScreenBoxes.Clip(new[] { new ScreenPoint(201, 20), new ScreenPoint(220, 80) }, 200, 100));
        Assert.Null(ScreenBoxes.Clip(new[] { new ScreenPoint(double.NaN, 1) }, 200, 100));
        Assert.Null(ScreenBoxes.Clip(Array.Empty<ScreenPoint>(), 200, 100));
        Assert.Null(ScreenBoxes.Clip(new[] { new ScreenPoint(1, 1) }, 0, 100));
    }

    [Fact]
    public void RecordAssemblyMatchesEveryFixtureFieldAndFiltersPrivateUserText()
    {
        using var fixtureReader = new Newtonsoft.Json.JsonTextReader(new StringReader(File.ReadAllText(Path.Combine(RepoLayout.Root, "packages/contracts/fixtures/view-capture/v2-rhino-full.json")))) { DateParseHandling = Newtonsoft.Json.DateParseHandling.None };
        var expected = JObject.Load(fixtureReader);
        expected.Remove("imageRef");
        JObject Point(JToken p) => new() { ["X"] = p["x"], ["Y"] = p["y"], ["Z"] = p["z"] };
        var viewport = new JObject {
            ["Id"] = expected["viewportId"], ["Name"] = expected["viewportName"], ["DisplayModeId"] = expected["displayMode"]!["id"],
            ["DisplayMode"] = expected["displayMode"]!["name"], ["Projection"] = expected["projection"], ["IsPageView"] = false, ["CameraValid"] = true,
            ["CameraLocation"] = Point(expected["camera"]!["location"]!), ["CameraTarget"] = Point(expected["camera"]!["target"]!),
            ["CameraUp"] = Point(expected["camera"]!["up"]!), ["LensLengthMillimeters"] = expected["camera"]!["lensLengthMillimeters"], ["Width"] = 1280, ["Height"] = 720,
        };
        var objects = new JArray(); var details = new JArray();
        foreach (var item in (JArray)expected["selection"]!["objects"]!)
        {
            objects.Add(new JObject { ["Id"] = item["id"], ["ObjectType"] = item["type"], ["Layer"] = item["layer"], ["Name"] = item["name"],
                ["BoundingBoxMin"] = Point(item["bbox"]!["min"]!), ["BoundingBoxMax"] = Point(item["bbox"]!["max"]!),
                ["ScreenBox"] = new JObject { ["X"] = (double)item["screenBox"]!["x"]! * 1280, ["Y"] = (double)item["screenBox"]!["y"]! * 720,
                    ["W"] = (double)item["screenBox"]!["w"]! * 1280, ["H"] = (double)item["screenBox"]!["h"]! * 720 } });
            var tags = (JObject)item["tags"]!.DeepClone(); tags["Private.Client"] = "secret"; tags["AiMo.Unrelated"] = "private"; tags["IFC.Name"] = " ";
            details.Add(new JObject { ["Id"] = item["id"], ["UserStrings"] = tags });
        }
        var selection = new JObject { ["Objects"] = objects, ["TotalCount"] = 3, ["Truncated"] = false };
        var actual = CaptureRecordBuilder.Build((JObject)expected["document"]!, viewport, selection, details, "8.31", "1.0.0", "Millimeters",
            Guid.Parse((string)expected["captureId"]!), "command", (string)expected["capturedAt"]!, 1280, 720, 3, "Structure overview");
        Assert.True(JToken.DeepEquals(expected, actual), actual.ToString());
        Assert.DoesNotContain("secret", actual.ToString());
        viewport["IsPageView"] = true;
        Assert.Throws<InvalidOperationException>(() => CaptureRecordBuilder.Build((JObject)expected["document"]!, viewport, selection, details,
            "8", "1", "Millimeters", Guid.NewGuid(), "command", "2026-10-16T00:00:00Z", 1280, 720, 0));
    }

    [Fact]
    public void SpoolIsAtomicBoundedAndIdempotent()
    {
        var directory = Path.Combine(Path.GetTempPath(), "aimo-capture-" + Guid.NewGuid());
        try
        {
            var id = Guid.NewGuid(); CaptureSpool.Write(directory, id, "{}\n"); CaptureSpool.Write(directory, id, "{}\n");
            Assert.Single(Directory.GetFiles(directory, "*.json"));
            for (int i = 1; i < 20; i++) CaptureSpool.Write(directory, Guid.NewGuid(), "{}\n");
            Assert.Equal("capture_spool_full", Assert.Throws<InvalidOperationException>(() => CaptureSpool.Write(directory, Guid.NewGuid(), "{}\n")).Message);
            Assert.Empty(Directory.GetFiles(directory, "*.tmp"));
            Assert.Equal("frame_too_large", Assert.Throws<InvalidOperationException>(() => CaptureSpool.Write(directory, Guid.NewGuid(), new string('x', CaptureSpool.FrameLimit + 1))).Message);
        }
        finally { if (Directory.Exists(directory)) Directory.Delete(directory, true); }
    }

    [Fact]
    public void CapturePipeSharesRouterScopeAndTextUsesBothLanguages()
    {
        Assert.Equal(ControlPipeNames.Router("architect").Replace("Router", "Capture"), ControlPipeNames.Capture("architect"));
        Assert.Contains("model viewport", HostCaptureText.Get("view_capture_page_viewport", false));
        Assert.Contains("模型视口", HostCaptureText.Get("view_capture_page_viewport", true));
        Assert.Contains(CaptureHotkeyChoice.DefaultCombination, HostCaptureText.Get("bindingHint", false));
        Assert.Contains(CaptureHotkeyChoice.DefaultCombination, HostCaptureText.Get("bindingHint", true));
    }
}
