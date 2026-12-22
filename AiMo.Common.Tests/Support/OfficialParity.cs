// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using AiMo.OfficialBaseline;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// The parity judge against the official McNeel rhinomcp baseline (host-integration 11.3–11.5).
    ///
    /// Inputs are four machine-readable facts and nothing else: the frozen upstream tool surface
    /// (<c>official-tools.json</c>, produced by <see cref="OfficialBaselineExtractor"/>), AiMo's alignment
    /// declaration (which AiMo operation answers each upstream tool, and a written reason for every divergence),
    /// the reverse table of AiMo's own capabilities, and the registered AiMo catalog (names; parameter and result
    /// schemas when the host builds are available). The community project is not an input.
    ///
    /// Every divergence is found mechanically and must carry a reason; a documented divergence that no longer
    /// diverges is also a finding, so the declaration cannot silently go stale.
    /// </summary>
    public static class OfficialParity
    {
        public const string BaselinesRoot = "openspec/baselines";
        public const string OfficialDirectory = BaselinesRoot + "/rhinomcp-official/b0e3f486";
        public const string OfficialToolsPath = OfficialDirectory + "/official-tools.json";
        public const string OfficialRecordPath = OfficialDirectory + "/BASELINE.md";
        public const string AlignmentPath = BaselinesRoot + "/aimo-official-alignment.json";
        public const string ExtraOperationsPath = BaselinesRoot + "/aimo-extra-operations.json";
        public const string ReportPath = BaselinesRoot + "/rhinomcp-parity-matrix.md";

        /// <summary>One AiMo operation as the judge sees it. Schemas are null when only the source scan is available.</summary>
        public sealed record AimoOperation(string Name, string Version, JObject? Parameters, JObject? Result);

        public sealed record Divergence(string Tool, string Key, string Detail, string? Reason);

        public sealed record Verdict(
            IReadOnlyList<string> Findings,
            IReadOnlyList<Divergence> Divergences,
            IReadOnlyDictionary<string, int> Matched,
            bool SurfacesCompared);

        /// <summary>
        /// Parses baseline JSON verbatim. Newtonsoft would otherwise turn ISO date strings (the upstream commit time)
        /// into DateTime values that print in the current culture, making the generated report machine-dependent.
        /// </summary>
        public static JObject Parse(string json)
        {
            using var reader = new Newtonsoft.Json.JsonTextReader(new System.IO.StringReader(json)) { DateParseHandling = Newtonsoft.Json.DateParseHandling.None };
            return JObject.Load(reader);
        }

        public static UpstreamInfo UpstreamOf(string officialToolsJson)
        {
            JObject upstream = (JObject)Parse(officialToolsJson)["upstream"]!;
            return new UpstreamInfo(
                (string)upstream["repository"]!, (string)upstream["commit"]!, (string)upstream["committed"]!, (string?)upstream["note"]);
        }

        /// <summary>snake_case and camelCase upstream names to AiMo's PascalCase: <c>include_data</c>, <c>includeHidden</c> → <c>IncludeData</c>, <c>IncludeHidden</c>.</summary>
        public static string Pascal(string name)
        {
            var builder = new StringBuilder(name.Length);
            bool upper = true;
            foreach (char c in name)
            {
                if (c == '_' || c == '-') { upper = true; continue; }
                builder.Append(upper ? char.ToUpperInvariant(c) : c);
                upper = false;
            }
            return builder.ToString();
        }

        public static Verdict Judge(JObject official, JObject alignment, JObject extras, IReadOnlyCollection<AimoOperation> registered)
        {
            var findings = new List<string>();
            var divergences = new List<Divergence>();
            var matched = new Dictionary<string, int>(StringComparer.Ordinal);
            var byName = registered.GroupBy(o => o.Name, StringComparer.Ordinal).ToDictionary(g => g.Key, g => g.First(), StringComparer.Ordinal);
            bool surfaces = registered.Count > 0 && registered.All(o => o.Parameters != null && o.Result != null);

            JObject[] tools = official["tools"]!.Cast<JObject>().ToArray();
            var officialNames = tools.Select(t => (string)t["name"]!).ToHashSet(StringComparer.Ordinal);
            JObject declared = (JObject?)alignment["tools"] ?? new JObject();

            foreach (JProperty entry in declared.Properties())
            {
                if (!officialNames.Contains(entry.Name))
                    findings.Add($"alignment names '{entry.Name}', which is not an official tool (community or invented names do not belong here)");
            }

            var counterparts = new HashSet<string>(StringComparer.Ordinal);
            foreach (JObject tool in tools)
            {
                string name = (string)tool["name"]!;
                if (declared[name] is not JObject decision)
                {
                    findings.Add($"official tool '{name}' has no alignment decision (counterpart or documented non-equivalence)");
                    continue;
                }

                string? nonEquivalent = (string?)decision["nonEquivalent"];
                string? counterpart = (string?)decision["counterpart"];
                if ((nonEquivalent == null) == (counterpart == null))
                {
                    findings.Add($"'{name}': declare exactly one of counterpart / nonEquivalent");
                    continue;
                }
                if (nonEquivalent != null)
                {
                    if (string.IsNullOrWhiteSpace(nonEquivalent)) findings.Add($"'{name}': non-equivalence without a reason");
                    foreach (string covered in ((JArray?)decision["coveredBy"])?.Values<string>().Select(x => x!) ?? Enumerable.Empty<string>())
                        if (!byName.ContainsKey(covered)) findings.Add($"'{name}': coveredBy '{covered}' is not a registered operation");
                    continue;
                }

                if (!byName.TryGetValue(counterpart!, out AimoOperation? operation))
                {
                    findings.Add($"'{name}': counterpart '{counterpart}' is not a registered operation");
                    continue;
                }
                counterparts.Add(counterpart!);
                if (!surfaces) continue;

                var comparer = new SurfaceComparer(name, tool, decision, operation);
                comparer.Run();
                matched[name] = comparer.Matched;
                divergences.AddRange(comparer.Divergences);
                findings.AddRange(comparer.Findings);
            }

            // Reverse table: everything registered that answers no official tool is AiMo's own and must say why.
            var own = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (JObject entry in ((JArray?)extras["operations"])?.Cast<JObject>() ?? Enumerable.Empty<JObject>())
            {
                string opName = (string)entry["name"]!;
                string reason = (string?)entry["reason"] ?? "";
                if (own.ContainsKey(opName)) findings.Add($"reverse table lists '{opName}' twice");
                own[opName] = reason;
                if (string.IsNullOrWhiteSpace(reason)) findings.Add($"reverse table: '{opName}' has no reason");
                if (!byName.ContainsKey(opName)) findings.Add($"reverse table: '{opName}' is not registered (stale entry)");
                if (counterparts.Contains(opName)) findings.Add($"reverse table: '{opName}' is the counterpart of an official tool, not an own capability");
                if (officialNames.Contains(opName)) findings.Add($"reverse table: '{opName}' is an official tool name");
            }
            foreach (string opName in byName.Keys.OrderBy(x => x, StringComparer.Ordinal))
            {
                if (!counterparts.Contains(opName) && !own.ContainsKey(opName))
                    findings.Add($"'{opName}' is registered, answers no official tool, and is not in the reverse table");
            }

            return new Verdict(findings, divergences, matched, surfaces);
        }

        /// <summary>Compares one official tool's parameter and result surfaces with its AiMo counterpart's schemas.</summary>
        sealed class SurfaceComparer
        {
            readonly string tool;
            readonly JObject officialTool;
            readonly AimoOperation operation;
            readonly Dictionary<string, string> documented;
            readonly HashSet<string> used = new(StringComparer.Ordinal);
            readonly Dictionary<string, string> parameterMap;
            readonly Dictionary<string, string> resultMap;
            readonly HashSet<string> errorTypes;

            public List<Divergence> Divergences { get; } = new();
            public List<string> Findings { get; } = new();
            public int Matched { get; private set; }

            public SurfaceComparer(string tool, JObject officialTool, JObject decision, AimoOperation operation)
            {
                this.tool = tool;
                this.officialTool = officialTool;
                this.operation = operation;
                documented = Map(decision["divergences"]);
                parameterMap = Map(decision["parameters"]);
                resultMap = Map(decision["results"]);
                errorTypes = (((JObject?)decision["errorShapes"])?["types"] as JArray)?.Values<string>().Select(x => x!).ToHashSet(StringComparer.Ordinal)
                    ?? new HashSet<string>(StringComparer.Ordinal);
                if (errorTypes.Count > 0 && string.IsNullOrWhiteSpace((string?)decision["errorShapes"]!["reason"]))
                    Findings.Add($"'{tool}': errorShapes without a reason");
            }

            static Dictionary<string, string> Map(JToken? token) =>
                (token as JObject)?.Properties().ToDictionary(p => p.Name, p => (string?)p.Value ?? "", StringComparer.Ordinal)
                ?? new Dictionary<string, string>(StringComparer.Ordinal);

            public void Run()
            {
                CompareParameters();
                CompareResults();
                foreach (string type in errorTypes.Where(t => !usedErrorTypes.Contains(t)))
                    Findings.Add($"'{tool}': errorShapes names '{type}', which the official results do not contain");
                foreach ((string key, _) in documented)
                    if (!used.Contains(key))
                        Findings.Add($"'{tool}': documented divergence '{key}' no longer diverges (remove it)");
                foreach ((string key, string reason) in documented)
                    if (string.IsNullOrWhiteSpace(reason))
                        Findings.Add($"'{tool}': divergence '{key}' has no reason");
                foreach (string key in parameterMap.Keys.Concat(resultMap.Keys).Where(k => !mapUsed.Contains(k)))
                    Findings.Add($"'{tool}': mapping for '{key}' matches no official path (remove it)");
            }

            readonly HashSet<string> mapUsed = new(StringComparer.Ordinal);

            void Diverge(string key, string detail)
            {
                used.Add(key);
                documented.TryGetValue(key, out string? reason);
                Divergences.Add(new Divergence(tool, key, detail, string.IsNullOrWhiteSpace(reason) ? null : reason));
                if (reason == null)
                    Findings.Add($"'{tool}' → {operation.Name}@{operation.Version}: undocumented divergence {key}: {detail}");
            }

            // ---------------------------------------------------------- parameters

            void CompareParameters()
            {
                JObject schema = operation.Parameters!;
                var reached = new HashSet<string>(StringComparer.Ordinal);
                foreach (JObject parameter in ((JArray?)officialTool["parameters"])?.Cast<JObject>() ?? Enumerable.Empty<JObject>())
                    CompareParameter(parameter, "param:", "", schema, reached);
                foreach (string property in Properties(schema).Keys.OrderBy(x => x, StringComparer.Ordinal))
                {
                    if (!reached.Contains(property)) Diverge("aimoParam:" + property, "AiMo parameter with no official counterpart");
                }
            }

            void CompareParameter(JObject parameter, string prefix, string aimoParent, JObject parentSchema, HashSet<string>? topLevel)
            {
                string name = (string)parameter["name"]!;
                string path = prefix + name;
                string key = path;
                string aimoPath = Resolve(parameterMap, path.Substring("param:".Length), aimoParent, Pascal(name));
                JObject? target = Navigate(operation.Parameters!, aimoPath, out JObject? owner, out string? leaf);
                if (topLevel != null && !aimoPath.Contains('.') && !aimoPath.Contains('[')) topLevel.Add(aimoPath);
                else if (topLevel != null) topLevel.Add(aimoPath.Split('.', '[')[0]);
                if (target == null)
                {
                    Diverge(key, $"official {Describe(parameter)} has no AiMo field '{aimoPath}'");
                    return;
                }

                string officialType = (string)parameter["jsonType"]!;
                string aimoType = TypeOf(target);
                bool officialRequired = (bool)parameter["required"]!;
                bool aimoRequired = owner != null && leaf != null && RequiredOf(owner).Contains(leaf);
                var problems = new List<string>();
                if (!TypesAgree(officialType, aimoType)) problems.Add($"type {officialType} vs {aimoType}");
                if (officialType == "array" && aimoType == "array")
                {
                    string? officialItem = (string?)parameter["itemJsonType"];
                    string aimoItem = TypeOf((JObject?)target["items"] ?? new JObject());
                    if (officialItem != null && !TypesAgree(officialItem, aimoItem)) problems.Add($"items {officialItem} vs {aimoItem}");
                }
                if (officialRequired != aimoRequired) problems.Add($"required {Lower(officialRequired)} vs {Lower(aimoRequired)}");
                if (problems.Count > 0) Diverge(key, $"'{aimoPath}': " + string.Join(", ", problems));
                else Matched++;

                if (parameter["fields"] is JArray fields)
                {
                    bool array = officialType == "array";
                    JObject? inner = array ? (JObject?)target["items"] : target;
                    if (inner == null || TypeOf(inner) != "object")
                    {
                        Diverge(path + (array ? "[]" : ""), $"official record fields have no AiMo object at '{aimoPath}'");
                        return;
                    }
                    foreach (JObject field in fields.Cast<JObject>())
                        CompareParameter(field, path + (array ? "[]." : "."), aimoPath + (array ? "[]" : ""), inner, null);
                }
            }

            static string Describe(JObject parameter) =>
                $"{(string)parameter["type"]!} {(string)parameter["name"]!}" + (((bool)parameter["required"]!) ? "" : " = " + ((string?)parameter["default"] ?? "null"));

            // ---------------------------------------------------------- results

            void CompareResults()
            {
                JObject schema = operation.Result!;
                JObject[] shapes = ((JArray?)officialTool["results"])?.Cast<JObject>().ToArray() ?? Array.Empty<JObject>();
                bool text = false;
                foreach (JObject shape in shapes) text |= CompareRoot(shape, schema);
                if (text) Diverge("result:text", "official returns bare text (prose) where AiMo returns a typed result");
            }

            /// <summary>Returns true when the root alternative is bare text.</summary>
            bool CompareRoot(JObject shape, JObject schema)
            {
                switch ((string)shape["kind"]!)
                {
                    case "text": return true;
                    case "content":
                        bool text = false;
                        foreach (JObject block in ((JArray)shape["blocks"]!).Cast<JObject>())
                        {
                            if ((string)block["kind"]! == "image") CompareImage(schema);
                            else text |= CompareRoot(block, schema);
                        }
                        return text;
                    case "object" when shape["type"] is JValue type && errorTypes.Contains((string)type!):
                        usedErrorTypes.Add((string)type!);
                        return false;
                    case "oneOf":
                        bool any = false;
                        foreach (JObject alternative in ((JArray)shape["oneOf"]!).Cast<JObject>()) any |= CompareRoot(alternative, schema);
                        return any;
                    default:
                        CompareNode(shape, "", "", schema);
                        return false;
                }
            }

            readonly HashSet<string> usedErrorTypes = new(StringComparer.Ordinal);

            void CompareImage(JObject schema)
            {
                string aimoPath = Resolve(resultMap, "<image>", "", "<image>");
                JObject? target = aimoPath == "<image>" ? null : Navigate(schema, aimoPath, out _, out _);
                if (target == null) Diverge("result:<image>", "official returns an image content block");
                else if (TypeOf(target) != "string") Diverge("result:<image>", $"image mapped to '{aimoPath}' of type {TypeOf(target)}");
                else Matched++;
            }

            void CompareNode(JObject shape, string officialPath, string aimoPath, JObject aimoSchema)
            {
                string kind = (string)shape["kind"]!;
                if (kind == "oneOf")
                {
                    foreach (JObject alternative in ((JArray)shape["oneOf"]!).Cast<JObject>()) CompareNode(alternative, officialPath, aimoPath, aimoSchema);
                    return;
                }
                if (kind == "object" && shape["type"] is JValue t && errorTypes.Contains((string)t!))
                {
                    usedErrorTypes.Add((string)t!);
                    return;
                }
                if (kind == "array")
                {
                    JObject items = (JObject)shape["items"]!;
                    string itemPath = officialPath + "[]";
                    JObject? aimoItems;
                    string aimoItemPath;
                    if (TryMap(resultMap, itemPath, out string mapped))
                    {
                        aimoItems = Navigate(operation.Result!, mapped, out _, out _);
                        aimoItemPath = mapped;
                    }
                    else
                    {
                        aimoItems = TypeOf(aimoSchema) == "array" ? (JObject?)aimoSchema["items"] : null;
                        aimoItemPath = aimoPath + "[]";
                    }
                    if (aimoItems == null)
                    {
                        Diverge("result:" + (itemPath.Length == 2 ? "[]" : itemPath), $"official array has no AiMo array at '{(aimoPath.Length == 0 ? "<root>" : aimoPath)}'");
                        return;
                    }
                    CompareNode(items, itemPath, aimoItemPath, aimoItems);
                    return;
                }
                if (kind == "object" && shape["fields"] is JArray fields)
                {
                    if (TypeOf(aimoSchema) != "object")
                    {
                        Diverge("result:" + officialPath, $"official object vs AiMo {TypeOf(aimoSchema)}");
                        return;
                    }
                    foreach (JObject field in fields.Cast<JObject>())
                    {
                        string fieldName = (string)field["name"]!;
                        string fieldPath = officialPath.Length == 0 ? fieldName : officialPath + "." + fieldName;
                        string target = Resolve(resultMap, fieldPath, aimoPath, Pascal(fieldName));
                        JObject? child = Navigate(operation.Result!, target, out _, out _);
                        if (child == null)
                        {
                            Diverge("result:" + fieldPath, $"official field has no AiMo field '{target}'");
                            continue;
                        }
                        CompareNode((JObject)field["value"]!, fieldPath, target, child);
                    }
                    return;
                }
                string key = "result:" + (officialPath.Length == 0 ? "<root>" : officialPath);
                string aimoType = TypeOf(aimoSchema);
                if (kind == "object")
                {
                    // An upstream type the extractor could not open (a RhinoCommon struct, say): the object must exist.
                    if (aimoType != "object") Diverge(key, $"official object ({(string?)shape["type"]}) vs AiMo {aimoType}");
                    else Matched++;
                    return;
                }
                if (kind == "scalar")
                {
                    string officialType = (string)shape["jsonType"]!;
                    if (!TypesAgree(officialType, aimoType)) Diverge(key, $"type {officialType} vs {aimoType}");
                    else Matched++;
                    return;
                }
                // unresolved / text inside a structure: presence was already established by the caller.
                Matched++;
            }

            /// <summary>
            /// The AiMo path an official path maps to: an explicit mapping when declared, else the default name under
            /// the AiMo parent. Mappings are absolute AiMo paths ("Edges[].From.ComponentId").
            /// </summary>
            string Resolve(Dictionary<string, string> map, string officialPath, string aimoParent, string defaultName) =>
                TryMap(map, officialPath, out string mapped) ? mapped
                    : aimoParent.Length == 0 ? defaultName : aimoParent + "." + defaultName;

            bool TryMap(Dictionary<string, string> map, string officialPath, out string mapped)
            {
                if (map.TryGetValue(officialPath, out string? value))
                {
                    mapUsed.Add(officialPath);
                    mapped = value;
                    return true;
                }
                mapped = "";
                return false;
            }
        }

        // ---------------------------------------------------------------- JSON schema helpers

        static string Lower(bool value) => value ? "true" : "false";

        static IReadOnlyDictionary<string, JObject> Properties(JObject schema) =>
            ((JObject?)schema["properties"])?.Properties().ToDictionary(p => p.Name, p => (JObject)p.Value, StringComparer.Ordinal)
            ?? new Dictionary<string, JObject>(StringComparer.Ordinal);

        static HashSet<string> RequiredOf(JObject schema) =>
            ((JArray?)schema["required"])?.Values<string>().Select(x => x!).ToHashSet(StringComparer.Ordinal) ?? new HashSet<string>(StringComparer.Ordinal);

        static string TypeOf(JObject schema) => schema["type"] switch
        {
            JValue v => (string)v!,
            JArray a => string.Join("|", a.Values<string>().Where(x => x != "null")),
            _ => schema["properties"] != null ? "object" : "any",
        };

        /// <summary>Navigates "A.B[].C" through properties and array items; also reports the owning object and leaf name.</summary>
        static JObject? Navigate(JObject root, string path, out JObject? owner, out string? leaf)
        {
            owner = null;
            leaf = null;
            JObject? node = root;
            foreach (string segment in path.Split('.'))
            {
                string name = segment;
                int arrays = 0;
                while (name.EndsWith("[]", StringComparison.Ordinal)) { name = name[..^2]; arrays++; }
                if (name.Length > 0)
                {
                    if (node == null || !Properties(node).TryGetValue(name, out JObject? child)) return null;
                    owner = node;
                    leaf = name;
                    node = child;
                }
                for (int i = 0; i < arrays; i++)
                {
                    node = node?["items"] as JObject;
                    if (node == null) return null;
                }
            }
            return node;
        }

        /// <summary>JSON types agree exactly, except that an unknown or open upstream type constrains nothing.</summary>
        static bool TypesAgree(string official, string aimo) =>
            official == aimo || official is "any" or "unknown" or "null" || aimo == "any";

        // ---------------------------------------------------------------- report

        /// <summary>The parity matrix, generated; the committed file must equal it byte for byte.</summary>
        public static string Report(JObject official, string officialSha256, JObject alignment, JObject extras,
            IReadOnlyCollection<AimoOperation> registered, Verdict verdict)
        {
            var sb = new StringBuilder();
            void Line(string text = "") => sb.Append(text).Append('\n');
            JObject upstream = (JObject)official["upstream"]!;
            JObject[] tools = official["tools"]!.Cast<JObject>().ToArray();
            JObject declared = (JObject)alignment["tools"]!;
            var ownReasons = ((JArray)extras["operations"]!).Cast<JObject>()
                .ToDictionary(o => (string)o["name"]!, o => (string)o["reason"]!, StringComparer.Ordinal);
            var counterpartOf = tools
                .Where(t => declared[(string)t["name"]!]?["counterpart"] != null)
                .GroupBy(t => (string)declared[(string)t["name"]!]!["counterpart"]!, StringComparer.Ordinal)
                .ToDictionary(g => g.Key, g => g.Select(t => (string)t["name"]!).OrderBy(x => x, StringComparer.Ordinal).ToArray(), StringComparer.Ordinal);

            Line("# rhinomcp parity matrix (generated)");
            Line();
            Line("<!-- Generated by AiMo.Common.Tests/RhinoMcpParityTests from openspec/baselines/. Do not edit by hand:");
            Line("     run the parity tests with AIMO_WRITE_PARITY_REPORT=1 after building both host plugins. -->");
            Line();
            Line("**Sole baseline:** McNeel official rhinomcp, commit `" + (string)upstream["commit"]! + "` (" + (string)upstream["committed"]! + "),");
            Line("`" + OfficialToolsPath + "` sha256 `" + officialSha256 + "`. The community project `jingcheng-chen/rhinomcp` is");
            Line("kept under `rhinomcp-community-reference/` as history only and takes no part in this judgement.");
            Line();
            int counterparts = tools.Count(t => declared[(string)t["name"]!]?["counterpart"] != null);
            int nonEquivalent = tools.Length - counterparts;
            int own = ownReasons.Count;
            int documented = verdict.Divergences.Count(d => d.Reason != null);
            Line($"- Official tools: **{tools.Length}** — with an AiMo counterpart: **{counterparts}**, documented non-equivalence: **{nonEquivalent}**.");
            Line($"- Registered AiMo operations: **{registered.Count}** — official counterparts: **{counterpartOf.Count}**, AiMo own (reverse table): **{own}**.");
            Line($"- Surface comparison: **{verdict.Matched.Values.Sum()}** matching parameter/result paths, **{documented}** documented divergences, **{verdict.Findings.Count}** findings.");
            Line();
            Line("Rules. Parameters are compared by name (snake/camel → Pascal, or an explicit mapping), JSON type, array item type and");
            Line("required-ness; results by path presence and JSON type through objects and arrays. Upstream defaults are recorded in the");
            Line("baseline but not compared: AiMo schemas publish no `default` keyword (the default is stated with each field).");
            Line("Upstream error payloads named under `errorShapes` are compared as a class: AiMo reports failures as typed error codes");
            Line("in the execution report, never as a success-shaped result. Every other difference is a divergence with a written reason.");
            Line();
            Line("## Official tools");
            Line();
            Line("| Official tool | Source | Decision | AiMo operation | Matching paths | Divergences |");
            Line("|---|---|---|---|---:|---:|");
            foreach (JObject tool in tools)
            {
                string name = (string)tool["name"]!;
                JObject decision = (JObject)declared[name]!;
                string source = (string)tool["source"]!;
                if (decision["counterpart"] is JValue c)
                {
                    int count = verdict.Divergences.Count(d => d.Tool == name);
                    verdict.Matched.TryGetValue(name, out int m);
                    Line($"| `{name}` | `{source}` | counterpart | `{(string)c!}` | {m} | {count} |");
                }
                else
                {
                    Line($"| `{name}` | `{source}` | non-equivalent | — | — | — |");
                }
            }
            Line();
            Line("## Divergences (official → AiMo)");
            foreach (IGrouping<string, Divergence> group in verdict.Divergences.GroupBy(d => d.Tool).OrderBy(g => g.Key, StringComparer.Ordinal))
            {
                JObject decision = (JObject)declared[group.Key]!;
                Line();
                Line($"### `{group.Key}` → `{(string)decision["counterpart"]!}`");
                Line();
                if (decision["errorShapes"] is JObject errors)
                {
                    Line($"- error payloads `{string.Join("`, `", ((JArray)errors["types"]!).Values<string>())}`: {Cell((string)errors["reason"]!)}");
                }
                foreach (Divergence d in group.OrderBy(d => d.Key, StringComparer.Ordinal))
                    Line($"- `{d.Key}` ({Cell(d.Detail)}): {Cell(d.Reason ?? "**UNDOCUMENTED**")}");
            }
            Line();
            Line("## Documented non-equivalence");
            Line();
            foreach (JObject tool in tools)
            {
                string name = (string)tool["name"]!;
                JObject decision = (JObject)declared[name]!;
                if (decision["nonEquivalent"] is not JValue reason) continue;
                string covered = decision["coveredBy"] is JArray by && by.Count > 0 ? " Covered by: `" + string.Join("`, `", by.Values<string>()) + "`." : "";
                Line($"- `{name}`: {Cell((string)reason!)}{covered}");
            }
            Line();
            Line("## AiMo operations by source");
            Line();
            Line("| Operation | Version | Source | Official tool(s) / reason |");
            Line("|---|---|---|---|");
            foreach (AimoOperation operation in registered.OrderBy(o => o.Name, StringComparer.Ordinal))
            {
                if (counterpartOf.TryGetValue(operation.Name, out string[]? officials))
                    Line($"| `{operation.Name}` | {operation.Version} | official counterpart | `{string.Join("`, `", officials)}` |");
                else
                    Line($"| `{operation.Name}` | {operation.Version} | AiMo own | {Cell(ownReasons.GetValueOrDefault(operation.Name) ?? "**UNREGISTERED**")} |");
            }
            if (verdict.Findings.Count > 0)
            {
                Line();
                Line("## Findings (red)");
                Line();
                foreach (string finding in verdict.Findings) Line("- " + Cell(finding));
            }
            return sb.ToString();
        }

        static string Cell(string text) => Regex.Replace(text, @"\s+", " ").Replace("|", "\\|").Trim();
    }
}
