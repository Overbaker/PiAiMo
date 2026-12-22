// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using AiMo.Common.Operations;
using Newtonsoft.Json.Linq;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// Parity with rhinomcp (PBT <b>P9 Parity</b>), judged against the <b>official McNeel baseline only</b>
    /// (host-integration 11.3–11.5; spec "官方 rhinomcp 为唯一对等基线").
    ///
    /// The report is a machine comparison of four files under <c>openspec/baselines/</c> with the registered catalog:
    /// the frozen upstream surface (<c>rhinomcp-official/b0e3f486/official-tools.json</c>, extracted from McNeel's
    /// C# source by <c>tools/AiMo.OfficialBaseline</c>), AiMo's alignment declaration, and the reverse table of AiMo's
    /// own operations. Every official tool is either answered by one AiMo operation, whose parameter and result
    /// surfaces are compared path by path, or documented as non-equivalent; every divergence carries a reason; every
    /// registered operation that answers no official tool is in the reverse table with a reason. The community
    /// project (<c>rhinomcp-community-reference/</c>) is history and takes no part.
    ///
    /// Two layers: the name-level judgement runs from a source scan of the registration calls and always runs; the
    /// surface judgement needs the published schemas, so it loads the built net8 host plugins (same precondition as
    /// <c>OperationParameterSurfaceTests</c>) and also pins the generated parity matrix.
    /// </summary>
    public class RhinoMcpParityTests
    {
        const string CommunityReference = OfficialParity.BaselinesRoot + "/rhinomcp-community-reference/a71aeb75";

        static string Read(string relativePath) => File.ReadAllText(RepoLayout.RootPath(relativePath.Split('/')));
        static JObject Json(string relativePath) => OfficialParity.Parse(Read(relativePath));

        static JObject Official() => Json(OfficialParity.OfficialToolsPath);
        static JObject Alignment() => Json(OfficialParity.AlignmentPath);
        static JObject Extras() => Json(OfficialParity.ExtraOperationsPath);

        /// <summary>
        /// Baselines live under a root independent of any change, so archiving a change never breaks parity. The
        /// community files stay as a historical reference (sha256 unchanged); nothing reads them for the judgement.
        /// </summary>
        [Fact]
        public void ParityBaseline_PathExists()
        {
            foreach (string file in new[] { OfficialParity.OfficialToolsPath, OfficialParity.OfficialRecordPath, OfficialParity.AlignmentPath,
                         OfficialParity.ExtraOperationsPath, OfficialParity.ReportPath, OfficialParity.BaselinesRoot + "/README.md" })
                Assert.True(File.Exists(RepoLayout.RootPath(file.Split('/'))), file);
            foreach (string file in new[] { "BASELINE.md", "non-equivalence.json", "rhinomcp-protocol.json" })
                Assert.True(File.Exists(RepoLayout.RootPath((CommunityReference + "/" + file).Split('/'))), file);

            string changes = RepoLayout.RootPath("openspec", "changes");
            string[] strays = new[] { "rhinomcp-protocol.json", "official-tools.json" }
                .SelectMany(name => Directory.EnumerateFiles(changes, name, SearchOption.AllDirectories))
                .ToArray();
            Assert.True(strays.Length == 0, "Baselines must not live inside change directories: " + string.Join(", ", strays));
        }

        /// <summary>The judge's inputs are the official files; no source of this judgement names the community baseline.</summary>
        [Fact]
        public void TheJudgement_ReadsNoCommunityFile()
        {
            string judge = File.ReadAllText(RepoLayout.PathOf(RepoProject.ContractsTests, "Support", "OfficialParity.cs"));
            Assert.DoesNotContain("rhinomcp-protocol.json", judge, StringComparison.Ordinal);
            Assert.DoesNotContain("non-equivalence.json", judge, StringComparison.Ordinal);
            Assert.DoesNotContain("a71aeb75", Read(OfficialParity.AlignmentPath), StringComparison.Ordinal);
            Assert.DoesNotContain("a71aeb75", Read(OfficialParity.ExtraOperationsPath), StringComparison.Ordinal);
        }

        /// <summary>
        /// The frozen baseline must be <b>that</b> file: editing it without a new recorded sha256 silently moves the
        /// standard. Updating = new upstream commit + regenerated JSON + new sha256 + rerun of this report.
        /// </summary>
        [Fact]
        public void TheFrozenBaseline_MatchesItsRecordedHash()
        {
            byte[] bytes = File.ReadAllBytes(RepoLayout.RootPath(OfficialParity.OfficialToolsPath.Split('/')));
            using SHA256 sha = SHA256.Create();
            string actual = Convert.ToHexString(sha.ComputeHash(bytes)).ToLowerInvariant();

            string recorded = Regex.Match(Read(OfficialParity.OfficialRecordPath), @"\b([0-9a-f]{64})\b").Groups[1].Value;
            Assert.False(string.IsNullOrEmpty(recorded), "BASELINE.md records no sha256.");
            Assert.Equal(recorded, actual);
            Assert.Equal(actual, AiMo.OfficialBaseline.OfficialBaselineExtractor.Sha256Hex(Encoding.UTF8.GetString(bytes)));
        }

        [Fact]
        public void TheFrozenBaseline_IsTheExtractorFormat_AtThePinnedCommit()
        {
            JObject official = Official();
            Assert.Equal(AiMo.OfficialBaseline.OfficialBaselineExtractor.Format, (string?)official["format"]);
            Assert.Equal("b0e3f486eb9ce8590cc06fd7e8585d06216ccd33", (string?)official["upstream"]!["commit"]);
            Assert.Contains("b0e3f486eb9ce8590cc06fd7e8585d06216ccd33", Read(OfficialParity.OfficialRecordPath), StringComparison.Ordinal);
            JArray tools = (JArray)official["tools"]!;
            Assert.Equal(tools.Count, (int)official["toolCount"]!);
            Assert.All(tools, tool => Assert.StartsWith("rhino/plugin/Tools/", (string)tool["source"]!, StringComparison.Ordinal));
        }

        /// <summary>Name level, from the source scan: every official tool decided, every AiMo operation accounted for.</summary>
        [Fact]
        public void TheNameLevelJudgement_HasNoFindings()
        {
            OfficialParity.Verdict verdict = OfficialParity.Judge(Official(), Alignment(), Extras(), ScannedOperations());
            Assert.False(verdict.SurfacesCompared);
            Assert.True(verdict.Findings.Count == 0, string.Join("\n", verdict.Findings));
        }

        /// <summary>
        /// Surface level, from the live catalogs: parameters and results of each counterpart compared path by path with
        /// the official surface; every divergence documented. The generated matrix must equal the committed one
        /// (set <c>AIMO_WRITE_PARITY_REPORT=1</c> to rewrite it after a deliberate change).
        /// </summary>
        [Fact]
        public void TheSurfaceJudgement_HasNoFindings_AndTheMatrixIsCurrent()
        {
            IReadOnlyList<OperationDescriptor> live = LiveHostCatalogs.Operations();
            OfficialParity.AimoOperation[] operations = live
                .Select(d => new OfficialParity.AimoOperation(d.Name, d.Version, JObject.Parse(d.ParameterSchema), JObject.Parse(d.ResultSchema)))
                .ToArray();
            // The live catalog and the source scan must agree, or one of the two judgements is looking at the wrong set.
            Assert.Equal(
                ScannedOperations().Select(o => o.Name + "@" + o.Version).OrderBy(x => x, StringComparer.Ordinal),
                operations.Select(o => o.Name + "@" + o.Version).OrderBy(x => x, StringComparer.Ordinal));

            JObject official = Official(), alignment = Alignment(), extras = Extras();
            OfficialParity.Verdict verdict = OfficialParity.Judge(official, alignment, extras, operations);
            Assert.True(verdict.SurfacesCompared);

            byte[] bytes = File.ReadAllBytes(RepoLayout.RootPath(OfficialParity.OfficialToolsPath.Split('/')));
            string sha = AiMo.OfficialBaseline.OfficialBaselineExtractor.Sha256Hex(Encoding.UTF8.GetString(bytes));
            string report = OfficialParity.Report(official, sha, alignment, extras, operations, verdict);
            string path = RepoLayout.RootPath(OfficialParity.ReportPath.Split('/'));
            if (Environment.GetEnvironmentVariable("AIMO_WRITE_PARITY_REPORT") == "1")
                File.WriteAllText(path, report, new UTF8Encoding(false));

            Assert.True(verdict.Findings.Count == 0, string.Join("\n", verdict.Findings));
            Assert.Equal(report, File.ReadAllText(path).Replace("\r\n", "\n"));
        }

        [Fact]
        public void TheParityCount_IsExactlyTheAgreedSplit()
        {
            JObject official = Official(), alignment = Alignment();
            JObject declared = (JObject)alignment["tools"]!;
            Assert.Equal(39, ((JArray)official["tools"]!).Count);
            int counterparts = declared.Properties().Count(p => p.Value["counterpart"] != null);
            Assert.Equal(22, counterparts);
            Assert.Equal(17, declared.Properties().Count(p => p.Value["nonEquivalent"] != null));

            // These move together with OperationRegistrationInvariantTests' registration total.
            OfficialParity.AimoOperation[] registered = ScannedOperations();
            int distinctCounterparts = declared.Properties().Select(p => (string?)p.Value["counterpart"]).Where(x => x != null).Distinct().Count();
            Assert.Equal(90, registered.Length);
            Assert.Equal(20, distinctCounterparts);
            Assert.Equal(registered.Length - distinctCounterparts, ((JArray)Extras()["operations"]!).Count);
        }

        // —— spec scenarios, on synthetic inputs ——

        static JObject SyntheticOfficial(params JObject[] tools) => new JObject { ["format"] = "x", ["upstream"] = new JObject(), ["tools"] = new JArray(tools) };

        static JObject SyntheticTool(string name, JArray? parameters = null, JArray? results = null) => new JObject
        {
            ["name"] = name, ["source"] = "rhino/plugin/Tools/X.cs",
            ["parameters"] = parameters ?? new JArray(),
            ["results"] = results ?? new JArray(new JObject { ["kind"] = "object", ["fields"] = new JArray() }),
        };

        static JObject Param(string name, string jsonType, bool required) =>
            new JObject { ["name"] = name, ["type"] = jsonType, ["jsonType"] = jsonType, ["nullable"] = false, ["required"] = required };

        static JObject Field(string name, string jsonType) =>
            new JObject { ["name"] = name, ["nullable"] = false, ["value"] = new JObject { ["kind"] = "scalar", ["jsonType"] = jsonType } };

        static OfficialParity.AimoOperation Op(string name, string parameters = "{\"type\":\"object\",\"properties\":{}}", string result = "{\"type\":\"object\",\"properties\":{}}") =>
            new(name, "1.0.0", JObject.Parse(parameters), JObject.Parse(result));

        static JObject Aligned(params (string Tool, JObject Decision)[] decisions) =>
            new JObject { ["tools"] = new JObject(decisions.Select(d => new JProperty(d.Tool, d.Decision))) };

        static JObject Own(params (string Name, string Reason)[] own) =>
            new JObject { ["operations"] = new JArray(own.Select(o => new JObject { ["name"] = o.Name, ["reason"] = o.Reason })) };

        /// <summary>
        /// Scenario "社区版不参与判定": a command only the community project has is neither required nor an excuse.
        /// Registered without a reverse-table reason it is red; its community existence changes nothing.
        /// </summary>
        [Fact]
        public void Scenario_ACommunityOnlyCommand_IsNeitherRequiredNorExempt()
        {
            JObject official = SyntheticOfficial(SyntheticTool("save_doc"));
            JObject alignment = Aligned(("save_doc", new JObject { ["counterpart"] = "save_document" }));
            // `get_scene_info` exists in the community enum; AiMo registering it without a reason is still red.
            var verdict = OfficialParity.Judge(official, alignment, Own(), new[] { Op("save_document"), Op("get_scene_info") });
            Assert.Contains(verdict.Findings, f => f.Contains("'get_scene_info' is registered", StringComparison.Ordinal));
            // …and not registering it is fine: nothing asks for it.
            verdict = OfficialParity.Judge(official, alignment, Own(), new[] { Op("save_document") });
            Assert.Empty(verdict.Findings);
            // A community name smuggled into the alignment is itself a finding.
            verdict = OfficialParity.Judge(official, Aligned(("save_doc", new JObject { ["counterpart"] = "save_document" }),
                ("get_scene_info", new JObject { ["nonEquivalent"] = "community has it" })), Own(), new[] { Op("save_document") });
            Assert.Contains(verdict.Findings, f => f.Contains("'get_scene_info', which is not an official tool", StringComparison.Ordinal));
        }

        /// <summary>Scenario "已登记的自有能力不判红" / "未登记的多余命令判红".</summary>
        [Fact]
        public void Scenario_OwnOperationsPassByTheReverseTable_AndOnlyByIt()
        {
            JObject official = SyntheticOfficial(SyntheticTool("save_doc"));
            JObject alignment = Aligned(("save_doc", new JObject { ["counterpart"] = "save_document" }));
            var ops = new[] { Op("save_document"), Op("gh_anchor_set") };
            Assert.Contains(OfficialParity.Judge(official, alignment, Own(), ops).Findings, f => f.Contains("'gh_anchor_set' is registered", StringComparison.Ordinal));
            Assert.Empty(OfficialParity.Judge(official, alignment, Own(("gh_anchor_set", "semantic anchor")), ops).Findings);
            Assert.Contains(OfficialParity.Judge(official, alignment, Own(("gh_anchor_set", " ")), ops).Findings, f => f.Contains("no reason", StringComparison.Ordinal));
            // A counterpart cannot also claim to be an own capability.
            Assert.Contains(OfficialParity.Judge(official, alignment, Own(("gh_anchor_set", "x"), ("save_document", "x")), ops).Findings,
                f => f.Contains("'save_document' is the counterpart", StringComparison.Ordinal));
        }

        /// <summary>Scenario "参数面分歧被抓": an upstream parameter AiMo lacks is red, naming the field, until documented.</summary>
        [Fact]
        public void Scenario_AParameterSurfaceDivergence_IsCaughtWithItsField()
        {
            JObject official = SyntheticOfficial(SyntheticTool("list_objects", new JArray(Param("include_hidden", "boolean", false), Param("limit", "integer", false))));
            var op = Op("get_objects", "{\"type\":\"object\",\"properties\":{\"Limit\":{\"type\":\"integer\"}}}");
            var verdict = OfficialParity.Judge(official, Aligned(("list_objects", new JObject { ["counterpart"] = "get_objects" })), Own(), new[] { op });
            Assert.Contains(verdict.Findings, f => f.Contains("param:include_hidden", StringComparison.Ordinal) && f.Contains("IncludeHidden", StringComparison.Ordinal));
            Assert.DoesNotContain(verdict.Findings, f => f.Contains("param:limit", StringComparison.Ordinal));

            JObject documented = new JObject { ["counterpart"] = "get_objects", ["divergences"] = new JObject { ["param:include_hidden"] = "hidden objects are a query predicate" } };
            Assert.Empty(OfficialParity.Judge(official, Aligned(("list_objects", documented)), Own(), new[] { op }).Findings);

            // Type and required-ness are compared too.
            var typed = Op("get_objects", "{\"type\":\"object\",\"properties\":{\"Limit\":{\"type\":\"string\"},\"IncludeHidden\":{\"type\":\"boolean\"}},\"required\":[\"IncludeHidden\"]}");
            verdict = OfficialParity.Judge(official, Aligned(("list_objects", new JObject { ["counterpart"] = "get_objects" })), Own(), new[] { typed });
            Assert.Contains(verdict.Findings, f => f.Contains("param:limit", StringComparison.Ordinal) && f.Contains("type integer vs string", StringComparison.Ordinal));
            Assert.Contains(verdict.Findings, f => f.Contains("param:include_hidden", StringComparison.Ordinal) && f.Contains("required false vs true", StringComparison.Ordinal));
        }

        /// <summary>Scenario "结果面分歧被抓": an upstream result structure AiMo does not return (a group list) is red.</summary>
        [Fact]
        public void Scenario_AResultSurfaceDivergence_IsCaughtWithItsStructure()
        {
            var groups = new JObject { ["name"] = "Groups", ["nullable"] = false, ["value"] = new JObject { ["kind"] = "array", ["items"] = new JObject { ["kind"] = "object", ["fields"] = new JArray(Field("Id", "string")) } } };
            var result = new JObject { ["kind"] = "object", ["fields"] = new JArray(Field("Count", "integer"), groups) };
            JObject official = SyntheticOfficial(SyntheticTool("g1_get_canvas_graph", results: new JArray(result)));
            var op = Op("gh_get_wire_graph", result: "{\"type\":\"object\",\"properties\":{\"Count\":{\"type\":\"integer\"}}}");
            var verdict = OfficialParity.Judge(official, Aligned(("g1_get_canvas_graph", new JObject { ["counterpart"] = "gh_get_wire_graph" })), Own(), new[] { op });
            Assert.Contains(verdict.Findings, f => f.Contains("result:Groups", StringComparison.Ordinal));
            Assert.DoesNotContain(verdict.Findings, f => f.Contains("result:Count", StringComparison.Ordinal));
        }

        /// <summary>A documented divergence that no longer diverges is red: the declaration cannot silently go stale.</summary>
        [Fact]
        public void AStaleDocumentedDivergence_IsAFinding()
        {
            JObject official = SyntheticOfficial(SyntheticTool("list_objects", new JArray(Param("limit", "integer", false))));
            var op = Op("get_objects", "{\"type\":\"object\",\"properties\":{\"Limit\":{\"type\":\"integer\"}}}");
            JObject stale = new JObject { ["counterpart"] = "get_objects", ["divergences"] = new JObject { ["param:limit"] = "was different once" } };
            Assert.Contains(OfficialParity.Judge(official, Aligned(("list_objects", stale)), Own(), new[] { op }).Findings,
                f => f.Contains("no longer diverges", StringComparison.Ordinal));
        }

        [Fact]
        public void SnakeAndCamelNames_NormalizeToPascal()
        {
            Assert.Equal("IncludeData", OfficialParity.Pascal("include_data"));
            Assert.Equal("IncludeHidden", OfficialParity.Pascal("includeHidden"));
            Assert.Equal("SrcId", OfficialParity.Pascal("src_id"));
            Assert.Equal("Path", OfficialParity.Pascal("path"));
        }

        [Fact]
        public void EveryOperationIsRegisteredExactlyOnce_AtOneVersion()
        {
            var seen = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach ((string name, _, string file) in EnumerateRegistrations())
            {
                Assert.False(seen.ContainsKey(name), $"'{name}' is registered twice ({seen.GetValueOrDefault(name)} and {file}).");
                seen[name] = file;
            }
        }

        /// <summary>
        /// Group files must actually be added to the catalog: a group written but missing from <c>Groups()</c> does not
        /// exist at runtime while the source scan says it does.
        /// </summary>
        [Theory]
        [InlineData("Rhino/Operations", "Rhino/Operations/RhinoOperations.cs")]
        [InlineData("Grasshopper/Operations", "Grasshopper/Operations/GhOperations.cs")]
        public void EveryOperationGroup_IsListedInTheCatalogBuilder(string directory, string builderPath)
        {
            string builder = File.ReadAllText(RepoLayout.Resolve(builderPath));

            string[] groups = Directory
                .EnumerateFiles(RepoLayout.Resolve(directory), "*.cs")
                .Where(path => File.ReadAllText(path).Contains(": OperationGroup<", StringComparison.Ordinal))
                .Select(Path.GetFileNameWithoutExtension)
                .OrderBy(x => x, StringComparer.Ordinal)
                .ToArray()!;

            Assert.NotEmpty(groups);
            foreach (string group in groups)
            {
                Assert.True(builder.Contains($"new {group}()", StringComparison.Ordinal),
                    $"{group} defines operations but is never added in {builderPath}; it would not exist at runtime.");
            }
        }

        // —— registered surface from source ——

        static OfficialParity.AimoOperation[] ScannedOperations() =>
            EnumerateRegistrations().Select(r => new OfficialParity.AimoOperation(r.Name, r.Version, null, null)).ToArray();

        static IEnumerable<(string Name, string Version, string File)> EnumerateRegistrations()
        {
            // Registration call sites only (Add<P,R>("name", "version", …)), top-level files of both operation folders.
            var pattern = new Regex(@"Add<[^>]+>\(\s*""(?<name>[a-z0-9_]+)""\s*,\s*""(?<version>[^""]+)""");

            foreach (string directory in new[] { "Rhino/Operations", "Grasshopper/Operations" })
            {
                string root = RepoLayout.Resolve(directory);
                foreach (string path in Directory.EnumerateFiles(root, "*.cs").OrderBy(x => x, StringComparer.Ordinal))
                {
                    foreach (Match match in pattern.Matches(File.ReadAllText(path)))
                    {
                        yield return (match.Groups["name"].Value, match.Groups["version"].Value, Path.GetFileName(path));
                    }
                }
            }
        }
    }
}
