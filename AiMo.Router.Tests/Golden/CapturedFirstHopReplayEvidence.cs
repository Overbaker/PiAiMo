// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using AiMo.Common.Execution;
using AiMo.Common.Transport;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace AiMo.Router.Tests.Golden;

/// <summary>
/// Read-only stage two of a live first-hop replay. Checks committed raw evidence before using
/// the original report comparer. No transport, expected-output recording, or external pass flag.
/// The caller pins the manifest; hashes establish integrity, not an independent host signature.
/// </summary>
internal sealed partial class CapturedFirstHopReplayEvidence
{
    internal const string BaselineSha = "505020eeebef00d23a8cabf8fae270ccb216c4b8867b7ce66235162f26caad55";
    internal const string ClientSha = "f2f597e217013fcea40e9dd9ae0f7c2431323a3c74589396e86e51f50f429e09";
    internal const string Schema = "aimo.captured-first-hop-replay/v1";
    internal const string Busy = "gh-code-target-busy", Changed = "gh-code-target-changed";
    internal static readonly string[] Samples = ["rhino-code-success", "rhino-code-compile-failed",
        "gh-code-success", "gh-code-compile-failed", "operation-success", "operation-not-found", Busy, Changed];
    static readonly Dictionary<string, string> RuntimePins = new()
    {
        ["golden_worker.py"] = "05f5cb5b47f55de6af94490ea13ee04850e55d95648154181a47ee06439be8d0",
        ["busy_capture.py"] = "49f32942e3919e9c99455cc15ed38ddd3ecef148b422d787165931fe6dd54150",
        ["busy_common.cs.part"] = "4adfd4bdf4bf14d0a4d238202c63eba86886c16942eb29054769ec0043cf8944",
        ["busy_owner.cs.template"] = "d358c29df7367d3ce051cadcebbd0ae3c9cb970edbb0dc1c2f83fc456c7c576a",
        ["busy_snapshot.cs.template"] = "1c44e4f6409212a2e07ca18ff161e90df663bf76ea75ff1f101abeb3d30f275b",
        ["busy_ui_probe.cs.template"] = "a9016b1254a87a72e1546acfd9017dc877896d72d52260bb7d36ede69fc34637",
        ["frozen_r2/gh_quiescence_probe.cs"] = "b3c5047454e285d733266ac9d31155b5f86be794bf97367273fa9dbb2ebe9cf7",
        ["frozen_r2/golden_capture.py"] = "132994e099f220f68a1679a7df07da560600fd249a54902824968083639058d3",
        ["frozen_r2/golden_capture_bridge.py"] = "dd2b8906bfa5ac83f24f7b15bf4d82553ea2b653150410d30ef6854cdb77681a"
    };
    readonly Inventory files;
    readonly JObject manifest, baseline;
    readonly string runtime;
    readonly HashSet<string> bridgeIds = new(), leaseIds = new(), runIds = new(), frameIds = new();
    readonly Dictionary<string, RouterGoldenSample> expected;

    internal sealed record Result(int RhinoMajor, string SampleName, string RequestId, string LeaseId,
        string RunId, string Status, IReadOnlyList<string> Differences);
    sealed record Exchange(string Label, JObject Request, JObject Response, JObject Run, JObject Report);

    CapturedFirstHopReplayEvidence(string path, string expectedSha)
    {
        Need(!string.IsNullOrWhiteSpace(path) && Path.IsPathFullyQualified(path), "Explicit absolute manifest path required");
        Need(IsHash(expectedSha, 64) && Hash(path) == expectedSha, "Explicit manifest SHA-256 mismatch");
        manifest = Parse(File.ReadAllText(path));
        Need(S(manifest, "schemaVersion") == Schema && IsHash(S(manifest, "sourceTree"), 40), "Manifest schema/source commit");
        files = new Inventory(Path.GetDirectoryName(Path.GetFullPath(path))!, A(manifest, "files"));
        string baselinePath = S(manifest, "baselinePath");
        Need(files.Digest(baselinePath) == BaselineSha, "Original LF baseline was changed");
        baseline = files.Json(baselinePath);
        var dto = ControlJson.Deserialize<RouterGoldenBaseline>(baseline.ToString(Formatting.None))!;
        Need(dto.SchemaVersion == RouterGoldenBaseline.CurrentSchemaVersion, "Baseline schema mismatch");
        expected = dto.Samples.Where(x => !x.IsComposerLane).ToDictionary(x => x.Name, StringComparer.Ordinal);
        SetEqual(expected.Keys, Samples, "Original baseline must contain all eight skill samples");
        Need(expected.Values.All(x => x.Request != null && x.Report != null && x.IsReplayable), "No excluded skill samples");
        runtime = S(manifest, "captureRuntimeDirectory");
        foreach (var pin in RuntimePins) Need(files.Digest(runtime + "/" + pin.Key) == pin.Value, "Frozen runtime changed: " + pin.Key);
    }

    internal static IReadOnlyList<Result> Validate(string path, string expectedSha) => new CapturedFirstHopReplayEvidence(path, expectedSha).ValidateAll();

    IReadOnlyList<Result> ValidateAll()
    {
        var generations = A(manifest, "generations").Cast<JObject>().ToArray();
        SetEqual(generations.Select(g => I(g, "rhinoMajor").ToString(CultureInfo.InvariantCulture)), ["7", "8"], "Exactly both Rhino generations required");
        var results = new List<Result>();
        var hosts = new HashSet<string>();
        foreach (var generation in generations)
        {
            int major = checked((int)I(generation, "rhinoMajor"));
            var context = files.Json(S(generation, "contextPath"));
            ValidateContext(context, major, S(manifest, "sourceTree"));
            Need(files.Digest(S(manifest, "deploymentManifestPath")) == S(context, "deploymentManifestSha256"), "Actual deployment manifest/context digest");
            Need(hosts.Add(S(context, "hostInstanceId")), "Both generations reused a host identity");
            string version = S(generation, "productVersion");
            Need(version.StartsWith(major + ".", StringComparison.Ordinal), "Full product version has wrong generation");
            var fixture = Fixture(generation, context);
            var captures = A(generation, "captures").Cast<JObject>().ToArray();
            SetEqual(captures.Select(c => S(c, "sampleName")), Samples, "Every generation requires all eight distinct samples");
            foreach (var capture in captures) results.Add(Capture(capture, context, version, fixture));
        }
        return results;
    }

    JObject Fixture(JObject generation, JObject c)
    {
        string dir = S(generation, "fixtureRequestDirectory");
        var (q, m) = Receipt(dir, "router");
        var options = Options(A(q, "argv"), "execute");
        Need(options["--host-instance-id"] == S(c, "hostInstanceId") && options["--document-id"] == S(c, "rhinoDocumentId")
            && options["--target"] == "Rhino", "Readiness requested another target");
        Need(files.Text(dir + "/stdin.bin") == SnapshotSource(c), "Readiness source differs from frozen snapshot");
        Need(files.Digest(dir + "/stdout.bin") == S(c, "fixtureEvidenceSha256"), "Readiness stdout digest differs from context");
        JObject report = files.Json(dir + "/stdout.bin");
        ValidateReport(report, Canon(S(report, "runId")));
        Need(S(report, "status") == "Succeeded" && S(O(report, "targetInfo"), "rhinoDocumentId") == S(c, "rhinoDocumentId"), "Readiness outcome/target");
        Need(Time(S(m, "startedUtc")) >= Time(S(c, "processStartUtc")), "Readiness predates process");
        JObject snapshot = StringResult(report);
        ValidateSnapshot(snapshot, c);
        return snapshot;
    }

    Result Capture(JObject capture, JObject c, string version, JObject fixture)
    {
        string sample = S(capture, "sampleName"), dir = S(capture, "requestDirectory"), outDir = dir + "/golden-evidence";
        var (q, m) = Receipt(dir, "golden");
        Archive(capture, q, dir);
        string requestId = S(q, "requestId"), leaseId = S(q, "leaseId");
        Need(bridgeIds.Add(requestId) && leaseIds.Add(leaseId), "Bridge request/lease reused");
        var options = Options(A(q, "argv"));
        SetEqual(options.Keys, ["--baseline", "--client", "--sample", "--run-id", "--timeout-seconds"], "Unexpected golden argv");
        string runId = Canon(options["--run-id"]);
        Need(options["--sample"] == sample && options["--timeout-seconds"] == "60", "Wrong sample/budget");
        string suffix = @"\auxiliary-tools\inputs\router-golden-v3.json";
        Need(options["--baseline"].EndsWith(suffix, StringComparison.Ordinal), "Unexpected original baseline input path");
        string stage = options["--baseline"][..^suffix.Length];
        Need(Regex.IsMatch(stage, @"^D:\\Skills\\p0-lab-20260905\\d3-[0-9a-f]{7}-[0-9a-f-]{36}$")
            && stage.Contains("d3-" + S(c, "sourceTree")[..7] + "-", StringComparison.Ordinal)
            && options["--client"] == stage + @"\auxiliary-tools\inputs\aimo_router_client.py", "Pinned input stage mismatch");
        JObject caller = (JObject)c.DeepClone();
        if (sample != Busy) caller.Remove("busy");
        Equal(files.Json(dir + "/stdin.bin"), caller, "Committed caller context");
        caller["requestId"] = requestId; caller["leaseId"] = leaseId;
        if (sample != Busy) Equal(files.Json(dir + "/context.json"), caller, "Derived context");
        var start = files.Json(dir + "/GOLDEN-BRIDGE-START.json");
        var end = files.Json(dir + "/GOLDEN-BRIDGE-RESULT.json");
        foreach (var j in new[] { start, end })
            Need(S(j, "requestId") == requestId && S(j, "leaseId") == leaseId && S(j, "mode") == "golden" && S(j, "runId") == runId, "Worker ownership/run mismatch");
        Need(S(start, "state") == "started" && S(end, "state") == "completed" && B(end, "canReleaseLease"), "Worker did not complete");
        Need(Time(S(m, "startedUtc")) >= Time(S(c, "processStartUtc")) && Time(S(start, "startedUtc")) <= Time(S(end, "finishedUtc"))
            && Time(S(end, "finishedUtc")) <= Time(S(m, "finishedUtc")), "Worker chronology");
        var artifact = files.Json(outDir + "/" + sample + ".evidence.json");
        Need(S(artifact, "state") == "terminal" && S(artifact, "sampleName") == sample && S(artifact, "bridgeRequestId") == requestId
            && S(artifact, "bridgeLeaseId") == leaseId && S(artifact, "baselineSha256") == BaselineSha && S(artifact, "referenceClientSha256") == ClientSha
            && S(artifact, "baselineRecordedCommit") == S(baseline, "RecordedCommit") && S(artifact, "baselineHostVersion") == S(baseline, "HostVersion"), "Capture provenance mismatch");
        Equal(O(artifact, "context"), caller, "Artifact context");
        var exchanges = Exchanges(outDir, c, version);
        string mainLabel = sample == Busy ? "03-replay" : "02-replay";
        Need(exchanges.ContainsKey(mainLabel), "Main Execute absent");
        var main = exchanges[mainLabel];
        Need(S(main.Run, "runId") == runId, "Main planned RunId changed");
        Equal(main.Request, O(artifact, "requestFrame"), "Artifact/request raw");
        Equal(main.Response, O(artifact, "responseFrame"), "Artifact/response raw");
        JObject original = (JObject)A(baseline, "Samples").Single(x => S(x, "Name") == sample)["Request"]!;
        double seconds = Time(S(original, "deadlineUtc")) <= Time(S(baseline, "RecordedAtUtc")) ? -5 : 60;
        var mappedAt = Time(S(main.Run, "deadlineUtc")).AddSeconds(-seconds);
        Need(mappedAt >= Time(S(start, "startedUtc")).AddSeconds(-1) && mappedAt <= Time(S(artifact, "finishedUtc")).AddSeconds(1), "Original deadline polarity/budget changed");
        ValidateRequest(original, main.Run, c, sample == Changed ? exchanges.GetValueOrDefault("01-mint")?.Report : null);
        Equal(Changes(original, main.Run), A(artifact, "requestChanges"), "Recorded request changes");
        Printed(dir, sample, q, runId, end, main.Report);
        if (sample == Busy) ValidateBusy(outDir, q, caller, artifact, end, exchanges, fixture);
        else Ordinary(outDir, q, sample, original, c, artifact, start, end, exchanges);
        var actual = ValidateReport(main.Report, runId);
        var differences = ExecutionReportComparer.Compare(expected[sample].Report!, actual).Select(x => x.ToString()).ToList();
        if (actual.Success != expected[sample].ExpectSuccess) differences.Add($"ExpectSuccess: {expected[sample].ExpectSuccess} != {actual.Success}");
        return new(checked((int)I(c, "rhinoMajor")), sample, requestId, leaseId, runId, S(main.Report, "status"), differences);
    }

    Dictionary<string, Exchange> Exchanges(string dir, JObject c, string version)
    {
        var requests = files.Under(dir).Where(p => p.EndsWith(".request.raw.json", StringComparison.Ordinal)).Order(StringComparer.Ordinal).ToArray();
        var responses = files.Under(dir).Where(p => p.EndsWith(".response.raw.json", StringComparison.Ordinal)).ToArray();
        SetEqual(responses, requests.Select(p => p.Replace(".request.raw.json", ".response.raw.json", StringComparison.Ordinal)), "Unpaired raw response/request");
        var result = new Dictionary<string, Exchange>(); int discoveries = 0;
        foreach (string path in requests)
        {
            var request = files.Json(path); var response = files.Json(path.Replace(".request.raw.json", ".response.raw.json", StringComparison.Ordinal));
            string id = Canon(S(request, "requestId"));
            Need(frameIds.Add(id) && I(request, "v") == 3 && I(response, "v") == 3 && S(response, "requestId") == id, "Raw V3/request correlation");
            string label = path[(dir.Length + 1)..^".request.raw.json".Length];
            Need(!label.Contains('/'), "Raw exchange outside flat evidence directory");
            Need(S(request, "runId") == Guid.Empty.ToString("D"), "Unexpected outer run pointer");
            if (S(request, "verb") == "ListInstances") { Keys(request, "v", "requestId", "runId", "verb"); Need(label == "00-discovery" && ++discoveries == 1, "Unexpected discovery"); Discovery(response, c, version); continue; }
            Need(S(request, "verb") == "Execute", "Unreviewed raw verb; status queries cannot substitute for Execute");
            Keys(request, "v", "requestId", "runId", "verb", "execute"); Keys(O(request, "execute"), "run");
            JObject run = O(O(request, "execute"), "run"), report = O(response, "execution");
            Need(S(run, "schemaVersion") == "aimo.skill-run/v2", "Execute skill-run schema mismatch");
            string runId = Canon(S(run, "runId")); Need(runIds.Add(runId), "Execute RunId reused");
            Need(S(response, "kind") == "Result", "Execute requires actual Result frame");
            ValidateReport(report, runId);
            Need(S(run, "hostInstanceId") == S(c, "hostInstanceId"), "Execute host drift");
            if (F(report, "targetInfo") is JObject actualTarget)
            {
                Need(S(actualTarget, "rhinoDocumentId") == S(c, "rhinoDocumentId"), "Actual terminal Rhino target drift");
                if (S(run, "kind") == "GhCode") Need(S(actualTarget, "documentId") == S(c, "ghDocumentId") && S(actualTarget, "instanceId") == S(c, "ghInstanceId"), "Actual terminal GH target drift");
            }
            Time(S(run, "deadlineUtc"));
            result.Add(label, new(label, request, response, run, report));
        }
        Need(discoveries == 1 && result.Count > 0, "Missing actual host discovery/Execute");
        return result;
    }

    static void Discovery(JObject response, JObject c, string version)
    {
        Need(S(response, "kind") != "Error", "Discovery failed");
        foreach (var pair in new[] { ("Rhino", "rhinoDocumentId"), ("Grasshopper", "ghDocumentId") })
        {
            var rows = A(response, "instances").Where(x => S(x, "hostInstanceId") == S(c, "hostInstanceId") && S(x, "kind") == pair.Item1).ToArray();
            Need(rows.Length == 1, "Host kind ambiguous/missing"); var row = rows[0];
            Need(S(row, "state") == "Ready" && I(row, "processId") == I(c, "processId") && Time(S(row, "processStartUtc")) == Time(S(c, "processStartUtc"))
                && S(row, "productVersion") == version, "Host process/version identity mismatch");
            var docs = A(row, "documents").Where(x => S(x, "documentId") == S(c, pair.Item2)).ToArray();
            Need(docs.Length == 1, "Actual selected document absent/ambiguous");
            if (pair.Item1 == "Grasshopper") Need(S(docs[0], "solverState") is "Idle" or "NeverSolved", "Discovery did not observe idle GH");
        }
    }

    void Ordinary(string dir, JObject q, string sample, JObject original, JObject c, JObject artifact, JObject start, JObject end, Dictionary<string, Exchange> xs)
    {
        var main = xs["02-replay"]; var required = new HashSet<string> { "02-replay" };
        Equal(O(files.Json(dir + "/pending-execute.json"), "requestFrame"), main.Request, "Durable main intent");
        Equal(A(files.Json(dir + "/pending-execute.json"), "changes"), A(artifact, "requestChanges"), "Durable request changes");
        var planned = new List<string> { S(main.Run, "runId") };
        if (sample == Changed)
        {
            Need(xs.ContainsKey("01-mint"), "Changed requires an actual mint Execute");
            var mint = xs["01-mint"]; required.Add(mint.Label);
            Need(S(mint.Run, "runId") == Uuid5(S(main.Run, "runId"), "p0-golden-mint") && S(mint.Report, "status") == "Succeeded", "Mint outcome/identity");
            var mapped = Mapped(original, mint.Run, c); mapped.Remove("targetRef"); Equal(mapped, mint.Run, "Original mint request");
            var proof = O(artifact, "mintPrecondition");
            Equal(O(proof, "requestFrame"), mint.Request, "Mint raw request"); Equal(O(proof, "responseFrame"), mint.Response, "Mint raw response");
            Need(S(proof, "liveHandle") == S(mint.Report, "targetHandle"), "Mint handle proof");
            Quiescence(dir, q, mint, c, F(proof, "quiescence"), xs, required);
            planned.Add(S(mint.Run, "runId"));
        }
        else Need(F(artifact, "mintPrecondition").Type == JTokenType.Null, "Unexpected mint precondition");
        Quiescence(dir, q, main, c, F(artifact, "quiescence"), xs, required);
        SetEqual(required, xs.Keys, "Unexpected/unaccounted Execute");
        SetEqual(A(start, "runIds").Values<string>()!, planned, "Planned intent coverage");
        SetEqual(A(end, "runIds").Values<string>()!, xs.Values.Select(x => S(x.Run, "runId")), "Complete Execute coverage");
        var terminals = new JArray(xs.Values.OrderBy(x => x.Label, StringComparer.Ordinal).Select(x => new JObject
        { ["runId"] = S(x.Run, "runId"), ["state"] = "terminal", ["status"] = S(x.Report, "status"), ["code"] = S(x.Report, "errorCode") }));
        Equal(A(end, "terminals"), terminals, "Original worker terminal list");
        Need(!B(end, "compared") && I(end, "clientExitCode") == 0, "Worker completion is separate from comparison");
        SetEqual(files.Under(dir).Where(x => Path.GetFileName(x).StartsWith("pending-", StringComparison.Ordinal)),
            required.Where(x => x.StartsWith("q-", StringComparison.Ordinal)).Select(x => dir + "/pending-" + x + ".json").Append(dir + "/pending-execute.json"), "Unexpected durable intent");
        foreach (var x in xs.Values.Where(x => S(x.Run, "kind") != "GhCode"))
            Need(S(x.Report, "status") is "Succeeded" or "Failed", "Non-GH cancellation/timeout lacks host completion proof");
    }

    void Quiescence(string dir, JObject q, Exchange owner, JObject c, JToken artifactProof, Dictionary<string, Exchange> xs, HashSet<string> used)
    {
        if (S(owner.Run, "kind") != "GhCode") { Need(artifactProof.Type == JTokenType.Null, "Unexpected non-GH fence"); return; }
        var proof = files.Json(dir + "/" + owner.Label + ".quiescence.json"); Equal(proof, artifactProof, "Raw-associated quiescence artifact");
        string id = S(owner.Run, "runId");
        Need(S(proof, "schemaVersion") == "aimo.p0-golden-quiescence/v1" && S(proof, "state") == "quiescent" && S(proof, "originalRunId") == id
            && S(proof, "bridgeRequestId") == S(q, "requestId") && S(proof, "bridgeLeaseId") == S(q, "leaseId"), "Quiescence ownership");
        if (S(proof, "method") == "pre-host-execute-refusal")
        {
            Need(PreexecuteRefusal(owner.Report), "Terminal status is not a host fence");
            var fields = new JObject(); foreach (var key in new[] { "status", "compileSucceeded", "errorCode", "compilationPhase", "targetInfo", "effects" }) fields[key] = F(owner.Report, key).DeepClone();
            Equal(O(proof, "observedFields"), fields, "Refusal fields"); return;
        }
        Need(S(proof, "method") == "actual-lease-fence", "Unknown fence proof");
        Target(owner, c, true);
        var observations = A(proof, "observations"); Need(observations.Count is >= 1 and <= 64, "Unbounded/missing actual fence probes");
        for (int i = 0; i < observations.Count; i++)
        {
            var observation = observations[i]; string label = "q-" + owner.Label + "-" + (i + 1).ToString("D2");
            Need(S(observation, "probeLabel") == label && xs.ContainsKey(label) && used.Add(label), "Quiescence sequence/coverage");
            var x = xs[label]; Helper(x, c, ProbeSource(id, c), S(owner.Run, "agentId") + "-quiescence");
            Need(S(observation, "probeRunId") == S(x.Run, "runId") && S(observation, "probeRequestId") == S(x.Request, "requestId"), "Probe frame correlation");
            var actual = StringResult(x.Report); Equal(F(observation, "observation"), actual, "Probe raw observation");
            bool complete = ValidateObservation(actual, id, S(c, "ghDocumentId"));
            Need(complete == (i == observations.Count - 1), "Probe sequence continues past completion or ends incomplete");
            var pending = files.Json(dir + "/pending-" + label + ".json");
            Need(S(pending, "bridgeRequestId") == S(q, "requestId") && S(pending, "bridgeLeaseId") == S(q, "leaseId"), "Probe durable owner");
            Equal(O(pending, "requestFrame"), x.Request, "Probe durable intent");
        }
        foreach (var key in new[] { "probeLabel", "probeRunId", "probeRequestId", "observation" }) Equal(F(proof, key), F(observations.Last!, key), "Final fence observation");
    }

    internal static bool PreexecuteRefusal(JObject r) => S(r, "status") == "Failed" && !B(r, "compileSucceeded")
        && S(r, "errorCode") is "CompileFailed" or "TargetChanged" && S(r, "compilationPhase") is "None" or "Parsing" or "Compiling" or "Failed"
        && F(r, "targetInfo").Type == JTokenType.Null && F(r, "effects").Type == JTokenType.Null;

    internal static bool ValidateObservation(JObject o, string runId, string docId)
    {
        Need(S(o, "schemaVersion") == "aimo.p0-quiescence/v1" && S(o, "runId") == runId && S(o, "targetdocId") == docId, "Observation identity");
        long count = I(o, "matchingCount"), incomplete = I(o, "matchingIncompleteCount"), active = I(o, "ActiveCount");
        Need(count is >= 0 and <= 1 && incomplete >= 0 && incomplete <= count && active >= count && B(o, "quiescent") == (incomplete == 0), "Contradictory actual fence counts");
        Time(S(o, "observedUTC")); return incomplete == 0;
    }

    internal static void ValidateRequest(JObject original, JObject actual, JObject context, JObject? mint)
    {
        var mapped = Mapped(original, actual, context);
        if (mint != null)
        {
            string handle = S(mint, "targetHandle"); string prefix = "aimo:gh/h=" + Compact(context, "hostInstanceId") + "/d=" + Compact(context, "ghDocumentId") + "/t=" + Compact(context, "ghInstanceId") + "/s=";
            Need(handle.StartsWith(prefix, StringComparison.Ordinal) && Regex.IsMatch(handle[prefix.Length..], "^[0-9a-f]{8}$") && Compact(context, "ghInstanceId") != "deadbeef", "Minted handle belongs to another fixture");
            mapped["targetRef"] = handle.Replace("/t=" + Compact(context, "ghInstanceId") + "/", "/t=deadbeef/", StringComparison.Ordinal);
            mapped["target"] = new JObject { ["kind"] = "Grasshopper" };
        }
        Equal(mapped, actual, "Original request changed beyond exact live identity mapping");
    }
    static JObject Mapped(JObject original, JObject actual, JObject c)
    {
        var mapped = (JObject)original.DeepClone(); mapped["runId"] = Canon(S(actual, "runId"));
        Time(S(actual, "deadlineUtc")); mapped["deadlineUtc"] = S(actual, "deadlineUtc"); mapped["hostInstanceId"] = S(c, "hostInstanceId");
        var target = O(mapped, "target");
        if (S(target, "kind") == "Rhino") target["rhinoDocumentId"] = S(c, "rhinoDocumentId");
        else { target["documentId"] = S(c, "ghDocumentId"); target["instanceId"] = S(c, "ghInstanceId"); }
        return mapped;
    }

    internal static ExecutionReport ValidateReport(JObject raw, string id)
    {
        foreach (var property in typeof(ExecutionReport).GetProperties()) F(raw, property.Name);
        Need(S(raw, "schemaVersion") == "aimo.execution/v2" && S(raw, "runId") == id && S(raw, "status") is "Succeeded" or "Failed" or "Cancelled" or "TimedOut", "Missing matching terminal report");
        var report = ControlJson.Deserialize<ExecutionReport>(raw.ToString(Formatting.None)) ?? throw new InvalidDataException("Empty report");
        Need(report.IsValidTerminal(out var reason), "Invalid terminal: " + reason);
        Need(B(raw, "success") == report.Success && F(raw, "inputRequest").Type == JTokenType.Null, "Wire Success/input contradicts computed terminal");
        return report;
    }

    void Archive(JObject capture, JObject request, string dir)
    {
        var archive = files.Json(S(capture, "archiveManifestPath"));
        string path = S(capture, "archivePath");
        Need(S(archive, "schema") == "aimo.golden-original-archive/v1" && S(archive, "requestId") == S(request, "requestId")
            && S(archive, "leaseId") == S(request, "leaseId") && B(archive, "taskReady") && !B(archive, "originalChildPresent") && !B(archive, "unresolvedPresent")
            && S(archive, "source") == @"D:\Skills\p0-lab-20260905\requests\" + S(request, "requestId"), "Original archive identity/termination");
        Need(files.Digest(path) == S(archive, "sha256") && files.Length(path) == I(archive, "bytes"), "Original archive bytes/hash");
        var rows = A(archive, "files");
        SetEqual(rows.Select(r => dir + "/" + S(r, "name")), files.Under(dir), "Original archive inventory completeness");
        foreach (var row in rows)
        {
            string name = dir + "/" + S(row, "name");
            Need(files.Digest(name) == S(row, "sha256") && files.Length(name) == I(row, "bytes"), "Original archive member hash");
        }
        // The global inventory pins the archive itself and all extracted bytes. Recheck the
        // compression/container independently too; never trust an extractor's passed flag.
        using var input = files.Open(path);
        using var gzip = new System.IO.Compression.GZipStream(input, System.IO.Compression.CompressionMode.Decompress);
        using var tar = new System.Formats.Tar.TarReader(gzip);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var actual = new List<string>();
        while (tar.GetNextEntry() is { } entry)
        {
            string name = entry.Name;
            while (name.StartsWith("./", StringComparison.Ordinal)) name = name[2..];
            if (name is "" or ".") { Need(entry.EntryType == System.Formats.Tar.TarEntryType.Directory, "Archive root type"); continue; }
            if (entry.EntryType == System.Formats.Tar.TarEntryType.Directory) name = name.TrimEnd('/');
            Inventory.SafeRelative(name); Need(seen.Add(name), "Duplicate archive member");
            if (entry.EntryType == System.Formats.Tar.TarEntryType.Directory) continue;
            Need(entry.EntryType is System.Formats.Tar.TarEntryType.RegularFile or System.Formats.Tar.TarEntryType.V7RegularFile, "Archive links/devices refused");
            Need((entry.DataStream != null || entry.Length == 0) && files.Length(dir + "/" + name) == entry.Length, "Archive member length: " + name);
            Need(Convert.ToHexString(SHA256.HashData(entry.DataStream ?? Stream.Null)).ToLowerInvariant() == files.Digest(dir + "/" + name), "Archive member raw bytes differ");
            actual.Add(dir + "/" + name);
        }
        SetEqual(actual, files.Under(dir), "Archive payload completeness");
    }

    (JObject Request, JObject Manifest) Receipt(string dir, string mode)
    {
        files.VerifyTree(dir);
        var q = files.Json(dir + "/request.json"); var m = files.Json(dir + "/manifest.json"); var r = files.Json(dir + "/ready.json");
        foreach (string key in new[] { "requestId", "leaseId" }) Need(Canon(S(q, key)) == S(m, key) && S(q, key) == S(r, key), "Committed ownership drift");
        Need(S(q, "mode") == mode && S(m, "mode") == mode && S(m, "state") == "terminal" && B(m, "inputsStillMatch")
            && I(m, "exitCode") == 0 && files.Text(dir + "/rc.txt").Trim() == "0", "No successful committed terminal receipt");
        Need(Time(S(m, "finishedUtc")) >= Time(S(m, "startedUtc")), "Bridge chronology");
        foreach (var (name, key) in new[] { ("request.json", "request"), ("stdin.bin", "stdin"), ("stdout.bin", "stdout"), ("stderr.bin", "stderr") })
        {
            string path = dir + "/" + name;
            Need(files.Digest(path) == S(m, key + "Sha256").ToLowerInvariant(), "Manifest raw hash: " + name);
            if (m.GetValue(key + "Bytes", StringComparison.OrdinalIgnoreCase) != null) Need(files.Length(path) == I(m, key + "Bytes"), "Manifest byte length");
            if (key is "request" or "stdin") Need(files.Digest(path) == S(r, key + "Sha256").ToLowerInvariant() && files.Length(path) == I(r, key + "Bytes"), "Ready raw hash/length");
        }
        Need(!files.Under(dir).Any(p => new[] { "UNRESOLVED.json", "unresolved.json", "indeterminate.json", "inconclusive.json", "owner-init-failed.json" }.Contains(Path.GetFileName(p))), "Unresolved/inconclusive evidence remains");
        return (q, m);
    }

    void Printed(string dir, string sample, JObject q, string runId, JObject end, JObject report)
    {
        string[] lines = files.Text(dir + "/stdout.bin").TrimEnd('\r', '\n').Split('\n');
        Need(lines.Length == (sample == Busy ? 1 : 2) && lines.All(x => !string.IsNullOrWhiteSpace(x)), "Unexpected fixed stdout record count");
        var last = Parse(lines[^1]);
        Need(S(last, "state") == "completed" && S(last, "sampleName") == sample && S(last, "requestId") == S(q, "requestId") && S(last, "runId") == runId, "Printed completion ownership");
        if (sample == Busy) { Keys(last, "state", "sampleName", "requestId", "runId", "comparisonPerformed"); Need(!B(last, "comparisonPerformed"), "Unexpected comparison claim"); }
        else
        {
            Equal(last, end, "Printed completed result"); var first = Parse(lines[0]);
            Keys(first, "state", "sampleName", "bridgeRequestId", "bridgeLeaseId", "runId", "status", "errorCode", "compared");
            Need(S(first, "state") == "terminal" && S(first, "sampleName") == sample && S(first, "bridgeRequestId") == S(q, "requestId") && S(first, "bridgeLeaseId") == S(q, "leaseId")
                && S(first, "runId") == runId && !B(first, "compared") && S(first, "status") == S(report, "status") && S(first, "errorCode") == S(report, "errorCode"), "Printed actual terminal mismatch");
        }
    }

    internal static void ValidateContext(JObject c, int major, string commit)
    {
        Keys(c, "hostInstanceId", "rhinoDocumentId", "ghDocumentId", "ghInstanceId", "temporaryTargetsConfirmed", "rhinoMajor", "processId", "processStartUtc", "sourceTree", "deploymentManifestSha256", "fixtureEvidenceSha256", "busy");
        foreach (string key in new[] { "hostInstanceId", "rhinoDocumentId", "ghDocumentId", "ghInstanceId" }) Canon(S(c, key));
        Keys(O(c, "busy"), "otherDocumentId"); Canon(S(O(c, "busy"), "otherDocumentId"));
        Need(S(O(c, "busy"), "otherDocumentId") != S(c, "ghDocumentId") && B(c, "temporaryTargetsConfirmed") && I(c, "rhinoMajor") == major && major is 7 or 8
            && I(c, "processId") > 0 && S(c, "sourceTree") == commit && IsHash(commit, 40)
            && IsHash(S(c, "deploymentManifestSha256"), 64) && IsHash(S(c, "fixtureEvidenceSha256"), 64), "Fixture context provenance/identity");
        Time(S(c, "processStartUtc"));
    }

    internal static JObject Parse(string text)
    {
        Need(text.Length <= 16 * 1024 * 1024, "JSON exceeds bound");
        using var reader = new JsonTextReader(new StringReader(text.TrimStart('\uFEFF'))) { DateParseHandling = DateParseHandling.None, MaxDepth = 128 };
        var j = JObject.Load(reader, new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
        Need(!reader.Read(), "Trailing JSON content");
        foreach (var obj in j.DescendantsAndSelf().OfType<JObject>())
            Need(obj.Properties().Select(p => p.Name).Distinct(StringComparer.OrdinalIgnoreCase).Count() == obj.Count, "Ambiguous case-insensitive JSON fields");
        return j;
    }
    internal static JToken F(JToken token, string name) => token is JObject obj && obj.GetValue(name, StringComparison.OrdinalIgnoreCase) is JToken value ? value : throw new InvalidDataException("Missing field: " + name);
    internal static string S(JToken token, string name) => F(token, name).Type == JTokenType.String ? F(token, name).Value<string>()! : throw new InvalidDataException("Not a string: " + name);
    internal static long I(JToken token, string name) => F(token, name).Type == JTokenType.Integer ? F(token, name).Value<long>() : throw new InvalidDataException("Not an integer: " + name);
    internal static bool B(JToken token, string name) => F(token, name).Type == JTokenType.Boolean ? F(token, name).Value<bool>() : throw new InvalidDataException("Not a boolean: " + name);
    internal static JObject O(JToken token, string name) => F(token, name) as JObject ?? throw new InvalidDataException("Not an object: " + name);
    internal static JArray A(JToken token, string name) => F(token, name) as JArray ?? throw new InvalidDataException("Not an array: " + name);
    internal static void Need(bool valid, string reason) { if (!valid) throw new InvalidDataException(reason); }
    static void Equal(JToken a, JToken b, string reason) => Need(JToken.DeepEquals(a, b), reason);
    internal static void SetEqual(IEnumerable<string> actual, IEnumerable<string> wanted, string reason)
    { var a = actual.ToArray(); var b = wanted.ToArray(); Need(a.Length == a.Distinct(StringComparer.Ordinal).Count() && a.Length == b.Length && a.ToHashSet(StringComparer.Ordinal).SetEquals(b), reason); }
    static void Keys(JObject obj, params string[] keys) => SetEqual(obj.Properties().Select(p => p.Name), keys, "Unexpected JSON keys");
    internal static bool IsHash(string text, int length) => text.Length == length && text.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f');
    internal static string Canon(string text) { Need(Guid.TryParseExact(text, "D", out var id) && id != Guid.Empty && id.ToString("D") == text, "Canonical nonempty UUID required"); return text; }
    static string Compact(JObject c, string key) => Canon(S(c, key)).Replace("-", "", StringComparison.Ordinal)[..8];
    internal static DateTimeOffset Time(string text)
    {
        Need(Regex.IsMatch(text, @"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,7})?(Z|[+-]\d{2}:\d{2})$")
            && DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.None, out _), "Explicit offset-aware timestamp required");
        return DateTimeOffset.Parse(text, CultureInfo.InvariantCulture);
    }
    internal static string Uuid5(string value, string name)
    {
        var id = Guid.Parse(Canon(value)); Span<byte> bytes = stackalloc byte[16]; id.TryWriteBytes(bytes, true, out _);
        byte[] hash = SHA1.HashData(bytes.ToArray().Concat(Encoding.UTF8.GetBytes(name)).ToArray()); hash[6] = (byte)((hash[6] & 15) | 80); hash[8] = (byte)((hash[8] & 63) | 128);
        return new Guid(hash.AsSpan(0, 16), true).ToString("D");
    }
    static string Hash(string path) { using var stream = File.OpenRead(path); return Convert.ToHexString(SHA256.HashData(stream)).ToLowerInvariant(); }
    static Dictionary<string, string> Options(JArray array, string? command = null)
    {
        string[] args = array.Select(x => x.Type == JTokenType.String ? x.Value<string>()! : throw new InvalidDataException("argv must contain strings")).ToArray();
        int start = command == null ? 0 : 1; Need(args.Length >= start && (start == 0 || args[0] == command) && (args.Length - start) % 2 == 0, "argv shape");
        var result = new Dictionary<string, string>();
        for (int i = start; i < args.Length; i += 2) Need(args[i].StartsWith("--", StringComparison.Ordinal) && result.TryAdd(args[i], args[i + 1]), "Duplicate/invalid argv option");
        return result;
    }
    static JArray Changes(JToken before, JToken after, string path = "")
    {
        var changes = new JArray();
        if (before is JObject a && after is JObject b)
            foreach (var key in a.Properties().Select(p => p.Name).Union(b.Properties().Select(p => p.Name)).Order(StringComparer.Ordinal))
            {
                if (a[key] == null || b[key] == null) changes.Add(new JObject { ["path"] = path + "/" + key, ["before"] = a[key]?.DeepClone(), ["after"] = b[key]?.DeepClone() });
                else foreach (var item in Changes(a[key]!, b[key]!, path + "/" + key)) changes.Add(item);
            }
        else if (!JToken.DeepEquals(before, after)) changes.Add(new JObject { ["path"] = path, ["before"] = before.DeepClone(), ["after"] = after.DeepClone() });
        return changes;
    }

    internal sealed class Inventory
    {
        readonly string root;
        readonly Dictionary<string, (long Bytes, string Sha)> rows = new(StringComparer.OrdinalIgnoreCase);
        internal Inventory(string root, JArray inventory)
        {
            this.root = Path.GetFullPath(root);
            foreach (var row in inventory)
            {
                string path = S(row, "path"); SafeRelative(path);
                Need(I(row, "bytes") >= 0 && IsHash(S(row, "sha256"), 64) && rows.TryAdd(path, (I(row, "bytes"), S(row, "sha256"))), "Invalid/duplicate inventory row");
                Verify(path);
            }
            Need(rows.Count > 0, "Empty evidence inventory");
        }
        internal static void SafeRelative(string path) => Need(path.Length > 0 && !path.Contains('\\') && !path.Contains(':') && !path.StartsWith('/') && path.Split('/').All(x => x.Length > 0 && x is not "." and not ".." && !x.EndsWith('.') && !x.EndsWith(' ')), "Unsafe evidence path");
        string Resolve(string path)
        {
            SafeRelative(path); string resolved = Path.Combine(root, path.Replace('/', Path.DirectorySeparatorChar));
            for (string? p = resolved; p != null; p = Path.GetDirectoryName(p)) Need((File.GetAttributes(p) & FileAttributes.ReparsePoint) == 0, "Evidence symlink/reparse point");
            return resolved;
        }
        internal void Verify(string path)
        {
            Need(rows.ContainsKey(path), "Uninventoried evidence: " + path); var row = rows[path]; string full = Resolve(path);
            Need(new FileInfo(full).Length == row.Bytes && Hash(full) == row.Sha, "Evidence bytes/hash mismatch: " + path);
        }
        internal string Text(string path) { Verify(path); Need(rows[path].Bytes <= 16 * 1024 * 1024, "Text exceeds bound"); return File.ReadAllText(Resolve(path), new UTF8Encoding(false, true)); }
        internal JObject Json(string path) => Parse(Text(path));
        internal string Digest(string path) { Verify(path); return rows[path].Sha; }
        internal long Length(string path) { Verify(path); return rows[path].Bytes; }
        internal Stream Open(string path) { Verify(path); return File.OpenRead(Resolve(path)); }
        internal IEnumerable<string> Under(string dir) => rows.Keys.Where(p => p.StartsWith(dir + "/", StringComparison.Ordinal));
        internal void VerifyTree(string dir)
        {
            SafeRelative(dir); string full = Resolve(dir);
            var options = new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = 0, IgnoreInaccessible = false };
            foreach (var entry in Directory.EnumerateFileSystemEntries(full, "*", options)) Need((File.GetAttributes(entry) & FileAttributes.ReparsePoint) == 0, "Evidence tree contains reparse point");
            SetEqual(Directory.EnumerateFiles(full, "*", options).Select(x => Path.GetRelativePath(root, x).Replace('\\', '/')), Under(dir), "Evidence tree/inventory completeness");
            foreach (var path in Under(dir)) Verify(path);
        }
    }
}
