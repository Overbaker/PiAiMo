// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Security.Cryptography;
using AiMo.Common.Execution;
using AiMo.Common.Transport;
using AiMo.Router.Tests.Golden;
using Newtonsoft.Json.Linq;
using V = AiMo.Router.Tests.Golden.CapturedFirstHopReplayEvidence;

namespace AiMo.Router.Tests;

public sealed class CapturedFirstHopReplayEvidenceTests
{
    const string Run = "12345678-1234-4234-8234-123456789abc";
    const string Host = "23456789-1234-4234-8234-123456789abc";
    const string Doc = "34567890-1234-4234-8234-123456789abc";
    const string Component = "45678901-1234-4234-8234-123456789abc";
    const string Other = "56789012-1234-4234-8234-123456789abc";
    const string RhinoDoc = "67890123-1234-4234-8234-123456789abc";
    const string Request = "78901234-1234-4234-8234-123456789abc";
    static JObject Context() => new()
    {
        ["hostInstanceId"] = Host, ["rhinoDocumentId"] = RhinoDoc, ["ghDocumentId"] = Doc, ["ghInstanceId"] = Component,
        ["temporaryTargetsConfirmed"] = true, ["rhinoMajor"] = 7, ["processId"] = 17, ["processStartUtc"] = "2026-09-05T00:00:00Z",
        ["sourceTree"] = new string('a', 40), ["deploymentManifestSha256"] = new string('b', 64), ["fixtureEvidenceSha256"] = new string('c', 64),
        ["busy"] = new JObject { ["otherDocumentId"] = Other }
    };
    static JObject Report() => V.Parse(ControlJson.Serialize(ExecutionReport.Succeeded(Guid.Parse(Run))));
    static JObject Observation() => new()
    {
        ["schemaVersion"] = "aimo.p0-quiescence/v1", ["runId"] = Run, ["targetdocId"] = Doc,
        ["matchingCount"] = 0, ["matchingIncompleteCount"] = 0, ["ActiveCount"] = 0, ["quiescent"] = true,
        ["observedUTC"] = "2026-09-05T01:00:00+00:00"
    };

    [Fact]
    public void MissingManifestFailsInsteadOfSkippingOrReturningZeroSamples() => Assert.Throws<InvalidDataException>(() => V.Validate("", ""));

    [Theory]
    [InlineData("{\"x\":1,\"x\":2}")]
    [InlineData("{\"X\":1,\"x\":2}")]
    [InlineData("{\"nested\":[{\"RunId\":1,\"runId\":2}]}")]
    [InlineData("{} {}")]
    public void JsonRejectsAmbiguousKeysAndExtraDocuments(string text) => Assert.ThrowsAny<Exception>(() => V.Parse(text));

    [Fact]
    public void JsonKeepsSevenDigitTimestampsAsOriginalStrings()
    {
        var j = V.Parse("{\"utc\":\"2026-09-05T01:00:00.1234567+08:00\"}");
        Assert.Equal(JTokenType.String, j["utc"]!.Type);
        Assert.Equal(TimeSpan.FromHours(8), V.Time(j["utc"]!.Value<string>()!).Offset);
    }

    [Theory]
    [InlineData("2026-09-05T01:00:00")]
    [InlineData("2026-09-05")]
    [InlineData("2026-99-05T01:00:00Z")]
    public void TimestampNeverGuessesOffset(string value) => Assert.Throws<InvalidDataException>(() => V.Time(value));

    [Theory]
    [InlineData("../outside")]
    [InlineData("a/../outside")]
    [InlineData("/absolute")]
    [InlineData("C:/absolute")]
    [InlineData("a\\b")]
    [InlineData("a//b")]
    [InlineData("file. ")]
    public void InventoryRejectsEscapingOrWindowsAliasedPaths(string path) => Assert.Throws<InvalidDataException>(() => V.Inventory.SafeRelative(path));

    [Fact]
    public void InventoryDetectsTamperingAfterInitialValidation()
    {
        WithDirectory(dir =>
        {
            string path = Path.Combine(dir, "frame.json"); File.WriteAllText(path, "{}");
            var inventory = new V.Inventory(dir, new JArray(Row("frame.json", path)));
            File.WriteAllText(path, "[]");
            Assert.Throws<InvalidDataException>(() => inventory.Json("frame.json"));
        });
    }

    [Fact]
    public void InventoryRejectsCaseAliasesAndUnlistedTreeMembers()
    {
        WithDirectory(dir =>
        {
            Directory.CreateDirectory(Path.Combine(dir, "capture")); string file = Path.Combine(dir, "capture", "frame.json"); File.WriteAllText(file, "{}");
            var row = Row("capture/frame.json", file); var alias = (JObject)row.DeepClone(); alias["path"] = "CAPTURE/FRAME.JSON";
            Assert.Throws<InvalidDataException>(() => new V.Inventory(dir, new JArray(row, alias)));
            var inventory = new V.Inventory(dir, new JArray(row)); File.WriteAllText(Path.Combine(dir, "capture", "UNRESOLVED.json"), "{}");
            Assert.Throws<InvalidDataException>(() => inventory.VerifyTree("capture"));
        });
    }

    [Fact]
    public void InventoryRequiresAHashForEveryRead()
    {
        WithDirectory(dir =>
        {
            string target = Path.Combine(dir, "target"); File.WriteAllText(target, "{}");
            var row = Row("target", target); var inventory = new V.Inventory(dir, new JArray(row));
            File.WriteAllText(Path.Combine(dir, "unlisted"), "{}");
            Assert.Throws<InvalidDataException>(() => inventory.Json("unlisted"));
            row["sha256"] = new string('0', 64);
            Assert.Throws<InvalidDataException>(() => new V.Inventory(dir, new JArray(row)));
        });
    }

    [Fact]
    public void ReportUsesOriginalDtoButChecksWireComputedSuccessBeforeComparison()
    {
        var raw = Report(); Assert.True(V.ValidateReport(raw, Run).Success);
        raw["Success"] = false;
        Assert.Throws<InvalidDataException>(() => V.ValidateReport(raw, Run));
    }

    [Theory]
    [InlineData("RunId", "23456789-1234-4234-8234-123456789abc")]
    [InlineData("Status", "Running")]
    [InlineData("Status", "InputRequired")]
    [InlineData("ErrorCode", "unexpected")]
    [InlineData("SchemaVersion", "aimo.execution/v1")]
    public void MalformedOrUncorrelatedReportCannotBecomeBaselineDifference(string field, string value)
    {
        var raw = Report(); raw[field] = value;
        Assert.Throws<InvalidDataException>(() => V.ValidateReport(raw, Run));
    }

    [Fact]
    public void MissingComparedFieldCannotBeFilledByDtoDefault()
    {
        var raw = Report(); raw.Remove("CompileSucceeded");
        Assert.Throws<InvalidDataException>(() => V.ValidateReport(raw, Run));
    }

    static JObject Original() => new()
    {
        ["runId"] = Other, ["deadlineUtc"] = "2026-09-01T01:00:00Z", ["hostInstanceId"] = Other,
        ["target"] = new JObject { ["kind"] = "Grasshopper" }, ["kind"] = "GhCode", ["agentId"] = "original-agent", ["fullCode"] = "original-code"
    };
    static JObject Mapped()
    {
        var r = Original(); r["runId"] = Run; r["deadlineUtc"] = "2026-09-05T01:01:00Z"; r["hostInstanceId"] = Host;
        r["target"] = new JObject { ["kind"] = "Grasshopper", ["documentId"] = Doc, ["instanceId"] = Component }; return r;
    }

    [Fact]
    public void RuntimeAddressMappingPreservesOriginalCodeAgentAndSelectors() => V.ValidateRequest(Original(), Mapped(), Context(), null);

    [Theory]
    [InlineData("fullCode")]
    [InlineData("agentId")]
    [InlineData("hostInstanceId")]
    public void MatchingExternalChangesAllowlistCannotHideModifiedOriginalRequest(string key)
    {
        var actual = Mapped(); actual[key] = key == "hostInstanceId" ? Other : "replacement";
        Assert.Throws<InvalidDataException>(() => V.ValidateRequest(Original(), actual, Context(), null));
    }

    [Fact]
    public void ChangedRequiresRealMintAndOnlyTheRecordedCorruptedTargetSegment()
    {
        var original = Original(); original["targetRef"] = "aimo:gh/h=old/d=old/t=deadbeef/s=old";
        string live = "aimo:gh/h=23456789/d=34567890/t=45678901/s=abcdef01";
        var mint = new JObject { ["targetHandle"] = live }; var actual = Mapped(); actual["target"] = new JObject { ["kind"] = "Grasshopper" };
        actual["targetRef"] = live.Replace("t=45678901", "t=deadbeef");
        V.ValidateRequest(original, actual, Context(), mint);
        mint["targetHandle"] = live.Replace("h=23456789", "h=99999999");
        Assert.Throws<InvalidDataException>(() => V.ValidateRequest(original, actual, Context(), mint));
        Assert.Throws<InvalidDataException>(() => V.ValidateRequest(original, actual, Context(), null));
    }

    [Fact]
    public void OwnerRunIdMatchesActualPythonUuid5Recipe() => Assert.Equal("9641fc70-5342-53ae-abbd-9e0f35d07489", V.Uuid5(Run, "p0-golden-causal-owner"));

    [Fact]
    public void ActualFenceCountsMustAgreeWithQuiescentFlag()
    {
        var o = Observation(); Assert.True(V.ValidateObservation(o, Run, Doc));
        o["matchingCount"] = 1; o["matchingIncompleteCount"] = 1; o["ActiveCount"] = 1;
        Assert.Throws<InvalidDataException>(() => V.ValidateObservation(o, Run, Doc));
        o["quiescent"] = false; Assert.False(V.ValidateObservation(o, Run, Doc));
        o["runId"] = Other; Assert.Throws<InvalidDataException>(() => V.ValidateObservation(o, Run, Doc));
    }

    [Fact]
    public void BusyReportNeverCountsAsPreHostRefusalFence()
    {
        var r = V.Parse(ControlJson.Serialize(ExecutionReport.Fault(Guid.Parse(Run), ExecutionStatus.Failed, "TargetAiMoGHBusy")));
        Assert.False(V.PreexecuteRefusal(r));
        r["ErrorCode"] = "TargetChanged"; Assert.True(V.PreexecuteRefusal(r));
        r["CompileSucceeded"] = true; Assert.False(V.PreexecuteRefusal(r));
    }

    static JObject Marker(string phase, long ticks, int seconds, bool ui = false) => new()
    {
        ["schemaVersion"] = "aimo.p0-golden-owner/v1", ["phase"] = phase, ["requestId"] = Request,
        ["ownerRunId"] = V.Uuid5(Run, "p0-golden-causal-owner"), ["intruderRunId"] = Run, ["documentId"] = Doc, ["processId"] = 17,
        ["ticks"] = ticks, ["stopwatchFrequency"] = 1000, ["threadId"] = ui ? 5 : 7, ["isUiThread"] = ui,
        ["fenceCompleted"] = phase == "actual-fence-completed", ["utc"] = $"2026-09-05T01:00:{seconds:D2}Z"
    };

    [Fact]
    public void OwnerMarkerRequiresActualProducerAndActualFenceIdentity()
    {
        var c = Context(); c["requestId"] = Request; var held = Marker("held", 1000, 1);
        V.ValidateMarker(held, "held", c, Run);
        held["isUiThread"] = true; Assert.Throws<InvalidDataException>(() => V.ValidateMarker(held, "held", c, Run));
        held["isUiThread"] = false; held["fenceCompleted"] = true;
        Assert.Throws<InvalidDataException>(() => V.ValidateMarker(held, "held", c, Run));
        held["fenceCompleted"] = false; held["ownerRunId"] = Other;
        Assert.Throws<InvalidDataException>(() => V.ValidateMarker(held, "held", c, Run));
    }

    [Theory]
    [InlineData("release-before-busy")]
    [InlineData("ui-outside-held")]
    [InlineData("gate-over-30")]
    [InlineData("abort-release")]
    [InlineData("foreign-frequency")]
    public void CausalProofRejectsReleaseOrUiThatDoesNotFollowActualBusy(string corruption)
    {
        var markers = new[] { Marker("held", 1000, 1), Marker("release-observed", 5000, 5), Marker("onload-return", 6000, 6), Marker("body-return", 7000, 7, true), Marker("actual-fence-completed", 8000, 8) };
        var ui = Marker("ui-ready", 2000, 2, true);
        var admission = new JObject { ["verifiedUtc"] = "2026-09-05T01:00:03Z" };
        var release = new JObject { ["utc"] = "2026-09-05T01:00:04Z", ["reason"] = "actual-intruder-Busy-terminal-observed-while-OnLoad-held" };
        V.ValidateCausalOrder(markers, ui, admission, release);
        switch (corruption)
        {
            case "release-before-busy": release["utc"] = "2026-09-05T01:00:02Z"; break;
            case "ui-outside-held": ui["ticks"] = 99999; break;
            case "gate-over-30": markers[1]["ticks"] = 32000; markers[2]["ticks"] = 33000; markers[3]["ticks"] = 34000; markers[4]["ticks"] = 35000; break;
            case "abort-release": release["reason"] = "abort"; break;
            case "foreign-frequency": ui["stopwatchFrequency"] = 100; break;
        }
        Assert.Throws<InvalidDataException>(() => V.ValidateCausalOrder(markers, ui, admission, release));
    }

    [Fact]
    public void BothGenerationsAndAllEightSamplesAreMandatoryWithoutDuplicates()
    {
        V.SetEqual(V.Samples, V.Samples, "coverage");
        Assert.Throws<InvalidDataException>(() => V.SetEqual(V.Samples.Take(7), V.Samples, "missing Busy/Changed"));
        Assert.Throws<InvalidDataException>(() => V.SetEqual(V.Samples.Append(V.Samples[0]), V.Samples, "duplicate"));
        Assert.Throws<InvalidDataException>(() => V.SetEqual(["7", "7"], ["7", "8"], "both generations"));
    }

    [Theory]
    [InlineData("lease")]
    [InlineData("extra-object")]
    [InlineData("wrong-controller")]
    [InlineData("edge")]
    public void ActualSnapshotMustKeepExactlyTheDedicatedIdleFixture(string corruption)
    {
        var controller = new JObject { ["instanceId"] = Component, ["type"] = "AiMo.Grasshopper.Component.AiMoComponent", ["edgeCount"] = 0, ["codeSha256"] = new string('a', 64) };
        var documents = new JArray(new JObject { ["documentId"] = Doc, ["displayName"] = "unnamed", ["filePath"] = "", ["solutionDepth"] = 0, ["enabled"] = true, ["objects"] = new JArray(controller) },
            new JObject { ["documentId"] = Other, ["displayName"] = "unnamed", ["filePath"] = "", ["solutionDepth"] = 0, ["enabled"] = true, ["objects"] = new JArray() });
        var snapshot = new JObject { ["schemaVersion"] = "aimo.p0-golden-fixture/v1", ["processId"] = 17, ["leaseCount"] = 0, ["utc"] = "2026-09-05T01:00:00Z", ["documents"] = documents };
        V.ValidateSnapshot(snapshot, Context());
        switch (corruption)
        {
            case "lease": snapshot["leaseCount"] = 1; break;
            case "extra-object": ((JArray)documents[1]["objects"]!).Add(controller.DeepClone()); break;
            case "wrong-controller": controller["instanceId"] = Other; break;
            case "edge": controller["edgeCount"] = 1; break;
        }
        Assert.Throws<InvalidDataException>(() => V.ValidateSnapshot(snapshot, Context()));
    }

    static JObject Row(string relative, string actual) => new() { ["path"] = relative, ["bytes"] = new FileInfo(actual).Length, ["sha256"] = Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(actual))).ToLowerInvariant() };
    static void WithDirectory(Action<string> action)
    {
        string dir = Path.Combine(Path.GetTempPath(), "aimo-captured-test-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(dir);
        try { action(dir); } finally { Directory.Delete(dir, true); }
    }
}
