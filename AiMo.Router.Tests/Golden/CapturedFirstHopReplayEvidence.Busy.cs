// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using Newtonsoft.Json.Linq;

namespace AiMo.Router.Tests.Golden;

internal sealed partial class CapturedFirstHopReplayEvidence
{
    string Render(string name, params (string Key, string Value)[] values)
    {
        string source = files.Text(runtime + "/" + name);
        source = ReplaceOnce(source, "/*COMMON*/", files.Text(runtime + "/busy_common.cs.part"));
        foreach (var value in values) source = ReplaceOnce(source, value.Key, value.Value);
        Need(!System.Text.RegularExpressions.Regex.IsMatch(source, "__[_A-Z]+__"), "Unrendered source placeholder");
        return source;
    }
    static string ReplaceOnce(string source, string key, string value)
    {
        int offset = source.IndexOf(key, StringComparison.Ordinal);
        Need(offset >= 0 && source.IndexOf(key, offset + key.Length, StringComparison.Ordinal) < 0, "Frozen source placeholder count");
        return source[..offset] + value + source[(offset + key.Length)..];
    }
    string SnapshotSource(JObject c) => Render("busy_snapshot.cs.template", ("__DOCUMENT_A__", S(c, "ghDocumentId")), ("__DOCUMENT_B__", S(O(c, "busy"), "otherDocumentId")));
    string ProbeSource(string originalRunId, JObject c) => ReplaceOnce(ReplaceOnce(files.Text(runtime + "/frozen_r2/gh_quiescence_probe.cs"),
        "__ORIGINAL_GH_RUN_ID__", originalRunId), "__GH_DOCUMENT_ID__", S(c, "ghDocumentId"));

    static JObject StringResult(JObject report)
    {
        Need(S(report, "status") == "Succeeded" && S(report, "resultType") == "string", "No successful actual string observation");
        return Parse(S(report, "resultText"));
    }

    static void Target(Exchange x, JObject c, bool gh)
    {
        JObject target = O(x.Run, "target");
        Need(S(x.Run, "hostInstanceId") == S(c, "hostInstanceId"), "Helper host mismatch");
        if (gh) Need(S(target, "kind") == "Grasshopper" && S(target, "documentId") == S(c, "ghDocumentId") && S(target, "instanceId") == S(c, "ghInstanceId"), "GH request target mismatch");
        else Need(S(target, "kind") == "Rhino" && S(target, "rhinoDocumentId") == S(c, "rhinoDocumentId"), "Rhino request target mismatch");
        var actual = F(x.Report, "targetInfo");
        if (actual.Type == JTokenType.Null)
            Need(gh && S(x.Report, "status") == "Failed" && S(x.Report, "errorCode") == "TargetAiMoGHBusy", "Missing actual target");
        else
        {
            Need(S(actual, "rhinoDocumentId") == S(c, "rhinoDocumentId"), "Report Rhino target mismatch");
            if (gh) Need(S(actual, "documentId") == S(c, "ghDocumentId") && S(actual, "instanceId") == S(c, "ghInstanceId"), "Report GH target mismatch");
        }
    }
    static void Helper(Exchange x, JObject c, string source, string agent, bool gh = false)
    {
        Need(S(x.Run, "kind") == (gh ? "GhCode" : "CSharpCode") && S(x.Run, "fullCode") == source && S(x.Run, "agentId") == agent, "Frozen helper code/kind/agent mismatch");
        Need(S(x.Run, "schemaVersion") == "aimo.skill-run/v2" && S(x.Run, "scope") == (gh ? "GhComponent" : "RhinoDocument"), "Helper schema/scope mismatch");
        Target(x, c, gh);
        Need(S(x.Report, "status") == "Succeeded", "Helper failed");
    }

    internal static JObject ValidateSnapshot(JObject snapshot, JObject c)
    {
        Need(S(snapshot, "schemaVersion") == "aimo.p0-golden-fixture/v1" && I(snapshot, "processId") == I(c, "processId") && I(snapshot, "leaseCount") == 0, "Snapshot process/lease mismatch");
        Need(Time(S(snapshot, "utc")) >= Time(S(c, "processStartUtc")), "Snapshot predates host");
        var docs = A(snapshot, "documents");
        SetEqual(docs.Select(x => S(x, "documentId")), [S(c, "ghDocumentId"), S(O(c, "busy"), "otherDocumentId")], "Snapshot dedicated document set");
        var identity = new JObject();
        foreach (var doc in docs)
        {
            var path = F(doc, "filePath");
            Need((path.Type == JTokenType.Null || path.Type == JTokenType.String && path.Value<string>() == "") && I(doc, "solutionDepth") == 0 && B(doc, "enabled"), "Dedicated document not unsaved/idle/enabled");
            var objects = A(doc, "objects"); bool controller = S(doc, "documentId") == S(c, "ghDocumentId");
            Need(objects.Count == (controller ? 1 : 0), "Unexpected dedicated fixture objects");
            if (controller)
            {
                var obj = objects[0];
                Need(S(obj, "instanceId") == S(c, "ghInstanceId") && S(obj, "type") == "AiMo.Grasshopper.Component.AiMoComponent"
                    && I(obj, "edgeCount") == 0 && IsHash(S(obj, "codeSha256"), 64), "Actual unconnected controller identity/type/code");
            }
            identity[S(doc, "documentId")] = new JObject { ["displayName"] = S(doc, "displayName"), ["filePath"] = path.DeepClone(),
                ["objects"] = new JArray(objects.Select(o => new JObject { ["instanceId"] = S(o, "instanceId"), ["type"] = S(o, "type") })) };
        }
        return identity;
    }

    internal static void ValidateMarker(JObject m, string phase, JObject c, string intruder)
    {
        Need(S(m, "schemaVersion") == "aimo.p0-golden-owner/v1" && S(m, "phase") == phase && S(m, "requestId") == S(c, "requestId")
            && S(m, "ownerRunId") == Uuid5(intruder, "p0-golden-causal-owner") && S(m, "intruderRunId") == intruder
            && S(m, "documentId") == S(c, "ghDocumentId") && I(m, "processId") == I(c, "processId"), "Owner marker identity mismatch");
        Need(I(m, "ticks") > 0 && I(m, "stopwatchFrequency") > 0 && I(m, "threadId") > 0 && B(m, "fenceCompleted") == (phase == "actual-fence-completed"), "Actual fence/clock evidence mismatch");
        bool ui = B(m, "isUiThread");
        if (phase is "held" or "release-observed" or "onload-return") Need(!ui, "OnLoad must hold on actual non-UI producer thread");
        if (phase is "ui-ready" or "body-return") Need(ui, "Actual UI response/solve not on UI thread");
        Time(S(m, "utc"));
    }

    internal static void ValidateCausalOrder(JObject[] markers, JObject ui, JObject admission, JObject release)
    {
        Need(markers.Length == 5, "Complete owner marker sequence required");
        Need(markers.All(m => I(m, "stopwatchFrequency") == I(markers[0], "stopwatchFrequency")), "Host clock frequency changed");
        for (int i = 0; i < 4; i++) Need(I(markers[i], "ticks") <= I(markers[i + 1], "ticks"), "Owner fence monotonic order");
        Need((decimal)I(markers[1], "ticks") - I(markers[0], "ticks") <= 30m * I(markers[0], "stopwatchFrequency"), "Owner gate exceeded 30 seconds");
        Need(markers.Take(3).All(m => I(m, "threadId") == I(markers[0], "threadId")) && I(markers[3], "threadId") != I(markers[0], "threadId"), "OnLoad/UI thread identity");
        Need(I(ui, "threadId") == I(markers[3], "threadId") && I(ui, "stopwatchFrequency") == I(markers[0], "stopwatchFrequency")
            && I(markers[0], "ticks") <= I(ui, "ticks") && I(ui, "ticks") <= I(markers[1], "ticks"), "UI did not observe the held owner");
        var times = new[] { Time(S(markers[0], "utc")), Time(S(ui, "utc")), Time(S(admission, "verifiedUtc")), Time(S(release, "utc")), Time(S(markers[1], "utc")) };
        for (int i = 0; i < times.Length - 1; i++) Need(times[i] <= times[i + 1], "Actual Busy terminal must precede normal release");
        Need(S(release, "reason") == "actual-intruder-Busy-terminal-observed-while-OnLoad-held", "Abort release cannot establish Busy acceptance");
    }

    void ValidateBusy(string dir, JObject q, JObject c, JObject artifact, JObject end, Dictionary<string, Exchange> xs, JObject fixture)
    {
        var intruder = xs["03-replay"]; string id = S(intruder.Run, "runId"), ownerId = Uuid5(id, "p0-golden-causal-owner");
        string[] qlabels = xs.Keys.Where(x => x.StartsWith("04-intruder-quiescence-", StringComparison.Ordinal)).Order(StringComparer.Ordinal).ToArray();
        Need(qlabels.Length is >= 1 and <= 8, "Missing/bounded Busy quiescence");
        SetEqual(qlabels, Enumerable.Range(1, qlabels.Length).Select(i => "04-intruder-quiescence-" + i.ToString("D2")), "Busy quiescence sequence");
        SetEqual(xs.Keys, new[] { "01-before", "02-owner", "02b-ui-ready", "03-replay", "05-after" }.Concat(qlabels), "Busy Execute coverage");
        var ids = xs.Values.Select(x => S(x.Run, "runId")).ToArray();
        SetEqual(A(end, "submittedRunIds").Values<string>()!, ids, "Busy final submitted coverage");
        SetEqual(A(artifact, "submittedRunIds").Values<string>()!, ids, "Busy artifact submitted coverage");
        Need(A(end, "pendingRunIds").Count == 0 && !B(end, "comparisonPerformed"), "Busy completion contains pending work/comparison");
        Need(S(intruder.Report, "status") == "Failed" && S(intruder.Report, "errorCode") == "TargetAiMoGHBusy", "No actual original Busy terminal");
        Target(intruder, c, true);
        var owner = xs["02-owner"];
        string ownerSource = Render("busy_owner.cs.template", ("__REQUEST_ID__", S(q, "requestId")), ("__OWNER_ID__", ownerId), ("__INTRUDER_ID__", id),
            ("__DOCUMENT_A__", S(c, "ghDocumentId")), ("__EVIDENCE_DIRECTORY__", @"D:\Skills\p0-lab-20260905\requests\" + S(q, "requestId") + @"\golden-evidence"));
        Helper(owner, c, ownerSource, "p0-golden-causal-owner", true);
        Need(S(owner.Run, "runId") == ownerId && S(owner.Report, "resultText") == "golden-onload-owner:" + ownerId, "Owner did not finish normally");
        Equal(O(artifact, "ownerRequestFrame"), owner.Request, "Actual owner request"); Equal(O(artifact, "ownerResponseFrame"), owner.Response, "Actual owner terminal");
        var markers = new[] { ("owner-held.json", "held"), ("owner-release-observed.json", "release-observed"), ("owner-onload-return.json", "onload-return"), ("owner-body-return.json", "body-return"), ("owner-fence.json", "actual-fence-completed") }
            .Select(pair => { var marker = files.Json(dir + "/" + pair.Item1); ValidateMarker(marker, pair.Item2, c, id); return marker; }).ToArray();
        var ui = xs["02b-ui-ready"];
        Helper(ui, c, Render("busy_ui_probe.cs.template", ("__REQUEST_ID__", S(q, "requestId")), ("__OWNER_ID__", ownerId), ("__INTRUDER_ID__", id), ("__DOCUMENT_A__", S(c, "ghDocumentId"))), "p0-golden-ui-availability");
        var uiMarker = StringResult(ui.Report); ValidateMarker(uiMarker, "ui-ready", c, id);
        var uiProof = files.Json(dir + "/ui-availability.json");
        Equal(uiProof, O(artifact, "uiAvailability"), "UI artifact"); Equal(O(uiProof, "requestFrame"), ui.Request, "UI request"); Equal(O(uiProof, "responseFrame"), ui.Response, "UI response"); Equal(O(uiProof, "observation"), uiMarker, "Actual UI marker");
        var admission = files.Json(dir + "/causal-admission.json"); var release = files.Json(dir + "/release-decision.json");
        Equal(admission, O(artifact, "causalProof"), "Actual admission proof"); Equal(O(admission, "requestFrame"), intruder.Request, "Admission actual Execute"); Equal(O(admission, "responseFrame"), intruder.Response, "Admission actual Result");
        Equal(O(admission, "ownerHeld"), markers[0], "Admission held owner"); Equal(O(admission, "uiAvailability"), uiProof, "Admission UI proof");
        Need(S(admission, "label") == "03-replay", "Status poll cannot substitute for original intruder");
        Need(S(release, "requestId") == S(q, "requestId") && S(release, "ownerRunId") == ownerId && S(release, "intruderRunId") == id, "Release ownership mismatch");
        Need(files.Text(dir + "/owner-release.token") == S(q, "requestId") + " " + ownerId + " " + id + " busy-terminal", "Abort/foreign owner release token");
        ValidateCausalOrder(markers, uiMarker, admission, release);
        var snapshots = new List<JObject>();
        foreach (string label in new[] { "01-before", "05-after" })
        {
            var x = xs[label]; Helper(x, c, SnapshotSource(c), "p0-golden-fixture-observer");
            var snapshot = StringResult(x.Report); Equal(snapshot, files.Json(dir + "/" + label + ".snapshot.json"), "Derived snapshot/raw");
            Equal(ValidateSnapshot(snapshot, c), ValidateSnapshot(fixture, c), "Dedicated graph changed from actual ready fixture"); snapshots.Add(snapshot);
        }
        Need(Time(S(markers[^1], "utc")) <= Time(S(snapshots[^1], "utc")), "Final snapshot precedes true owner fence");
        var observations = new JArray();
        foreach (string label in qlabels)
        {
            var x = xs[label]; Helper(x, c, ProbeSource(id, c), "p0-golden-quiescence");
            var observation = StringResult(x.Report); bool complete = ValidateObservation(observation, id, S(c, "ghDocumentId"));
            if (label == qlabels[^1]) Need(complete && I(observation, "ActiveCount") == 0, "No final real zero-lease observation");
            else Need(!complete || I(observation, "ActiveCount") != 0, "Busy probe continued after completion");
            observations.Add(new JObject { ["label"] = label, ["requestFrame"] = x.Request.DeepClone(), ["responseFrame"] = x.Response.DeepClone(), ["observation"] = observation });
        }
        Equal(observations, A(artifact, "quiescenceObservations"), "Complete Busy quiescence sequence"); Equal(observations.Last!, F(artifact, "intruderQuiescence"), "Final actual Busy fence");
        SetEqual(files.Under(dir).Where(x => Path.GetFileName(x).StartsWith("pending-", StringComparison.Ordinal)), xs.Keys.Select(x => dir + "/pending-" + x + ".json"), "Durable Busy intent set");
        foreach (var x in xs.Values)
        {
            var pending = files.Json(dir + "/pending-" + x.Label + ".json");
            Need(S(pending, "requestId") == S(q, "requestId") && S(pending, "leaseId") == S(q, "leaseId"), "Durable Busy ownership"); Equal(O(pending, "requestFrame"), x.Request, "Durable Busy Execute");
        }
        var hashes = O(end, "rawHashes");
        var expectedHashes = files.Under(dir).Where(p => p.EndsWith(".request.raw.json", StringComparison.Ordinal) || p.EndsWith(".response.raw.json", StringComparison.Ordinal))
            .Select(Path.GetFileName).Concat(new[] { "owner-held.json", "owner-release-observed.json", "owner-onload-return.json", "owner-body-return.json", "owner-fence.json", "release-decision.json", "owner-release.token", "causal-admission.json", "ui-availability.json" });
        SetEqual(hashes.Properties().Select(p => p.Name), expectedHashes!, "Original worker raw/proof hash completeness");
        foreach (var row in hashes.Properties()) Need(!row.Name.Contains('/') && files.Digest(dir + "/" + row.Name) == row.Value.Value<string>(), "Original worker raw hash mismatch");
    }
}
