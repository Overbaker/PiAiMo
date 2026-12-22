// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading;
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using AiMo.TestSupport;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// host-integration 9.1 / 9.2 / 9.6 (user decisions Q1–Q3, 2026-09-25).
    ///
    /// V1 / H5: an operation's schema <c>required</c> set SHALL equal the set of fields the binder refuses when
    /// absent. Before this change the binder silently bound a missing non-nullable value field to its CLR default
    /// while the schema listed it as required. The live-registry half of V1 runs at plugin load
    /// (<c>OperationCatalog.Register</c> asserts it for every registration); these tests prove that assertion and
    /// the binder rule on Linux, and pin the reviewed required set of every registered operation (V4).
    /// </summary>
    public class OperationParameterSurfaceTests
    {
        // —— V1: binder refusal == schema required ——

        public enum Shade { Dark = 0, Light = 1 }

        public sealed class Inner
        {
            public double X { get; set; }
            public double? Y { get; set; }
        }

        public sealed class Sample
        {
            public Guid Id { get; set; }
            public bool Flag { get; set; }
            public Shade Mode { get; set; }
            public int? Limit { get; set; }
            public bool? Optional { get; set; }
            public Shade? OptionalMode { get; set; }
            public string Name { get; set; } = "";
            public Inner? Nested { get; set; }
            public Inner[] Items { get; set; } = Array.Empty<Inner>();
            public long Big { get; set; }
            public DateTimeOffset When { get; set; }
        }

        public sealed class AllOptional
        {
            public int? A { get; set; }
            public string B { get; set; } = "";
            public double[] C { get; set; } = Array.Empty<double>();
        }

        static string[] SchemaRequired(Type type)
        {
            JToken? required = JObject.Parse(OperationSchema.Generate(type))["required"];
            return required == null
                ? Array.Empty<string>()
                : required.Values<string>().Select(x => x!).OrderBy(x => x, StringComparer.Ordinal).ToArray();
        }

        [Theory]
        [InlineData(typeof(Sample))]
        [InlineData(typeof(AllOptional))]
        [InlineData(typeof(Inner))]
        public void TheFieldsTheBinderRefusesWhenMissing_AreExactlyTheSchemaRequiredSet(Type type)
        {
            string[] refused = OperationBinding.RefusedWhenMissing(type).OrderBy(x => x, StringComparer.Ordinal).ToArray();
            Assert.Equal(SchemaRequired(type), refused);
        }

        [Fact]
        public void TheSampleRequiredSet_IsTheNonNullableValueFields()
        {
            Assert.Equal(new[] { "Big", "Flag", "Id", "Mode", "When" }, SchemaRequired(typeof(Sample)));
        }

        [Fact]
        public void AMissingRequiredField_IsRefused_NotBoundToItsDefault()
        {
            var ex = Assert.Throws<OperationBindingException>(() => OperationBinding.Bind<Inner>(new JObject()));
            Assert.Contains("X", ex.Message, StringComparison.Ordinal);
            Assert.Equal(3.0, OperationBinding.Bind<Inner>(new JObject { ["X"] = 3 }).X);
        }

        [Fact]
        public void NestedRequiredFields_AreRefusedToo_BecauseTheSchemaListsThemAtEveryLevel()
        {
            var complete = new JObject
            {
                ["Id"] = Guid.NewGuid().ToString(), ["Flag"] = true, ["Mode"] = "Light", ["Big"] = 1,
                ["When"] = "2026-09-25T00:00:00Z",
            };
            Assert.Null(OperationBinding.Bind<Sample>(complete).Nested);

            var withNested = (JObject)complete.DeepClone();
            withNested["Nested"] = new JObject { ["Y"] = 1 };
            Assert.Throws<OperationBindingException>(() => OperationBinding.Bind<Sample>(withNested));

            withNested["Nested"] = new JObject { ["X"] = 2 };
            Assert.Equal(2.0, OperationBinding.Bind<Sample>(withNested).Nested!.X);

            var inArray = (JObject)complete.DeepClone();
            inArray["Items"] = new JArray(new JObject { ["X"] = 1 }, new JObject { ["Y"] = 1 });
            Assert.Throws<OperationBindingException>(() => OperationBinding.Bind<Sample>(inArray));
        }

        [Fact]
        public void OmittedOptionalFields_BindAsNull_SoTheHandlerCanApplyItsDocumentedDefault()
        {
            AllOptional bound = OperationBinding.Bind<AllOptional>(new JObject());
            Assert.Null(bound.A);
        }

        [Fact]
        public void AMissingRequiredField_ReachesTheCallerAsInvalidOperationParameters()
        {
            var catalog = new OperationCatalog<object>();
            catalog.Register<Inner, Inner>("probe", "1.0.0", TargetScopeSelector.Host, OperationMutability.ReadOnly,
                (_, p) => p);
            var ex = Assert.Throws<OperationLookupException>(() => catalog.Prepare("probe", "1.0.0", new JObject()));
            Assert.Equal(SkillErrorCodes.InvalidOperationParameters, ex.Code);
        }

        /// <summary>
        /// A property the schema calls required but the binder never reads (here: <c>[JsonIgnore]</c>) is exactly the
        /// published-versus-accepted split V1 forbids; registration refuses the catalog instead of loading it.
        /// </summary>
        public sealed class Divergent
        {
            [JsonIgnore]
            public int Hidden { get; set; }
        }

        [Fact]
        public void Registration_RefusesAnOperationWhoseRequiredSetDiffersFromItsRefusalSet()
        {
            var catalog = new OperationCatalog<object>();
            var ex = Assert.Throws<InvalidOperationException>(() => catalog.Register<Divergent, Inner>(
                "divergent", "1.0.0", TargetScopeSelector.Host, OperationMutability.ReadOnly, (_, __) => new Inner()));
            Assert.Contains("differs", ex.Message, StringComparison.Ordinal);
        }

        // —— ExpectedGeneration == 0 means "not supplied": run at the current generation (2026-10-13) ——

        sealed class Ctx
        {
            public long Generation = 1;
        }

        sealed class NoParameters
        {
        }

        sealed class Adapter : IOperationHostAdapter<Ctx>
        {
            public readonly Ctx Context = new Ctx();
            public void InvokeOnHostThread(Action action) => action();

            public bool TryResolveTarget(ExecutionRequest request, CancellationToken cancellationToken,
                out Ctx context, out string errorCode, out string detail)
            {
                context = Context;
                errorCode = "";
                detail = "";
                return true;
            }

            public IReadOnlyCollection<Guid> SnapshotObjectIds(Ctx context) => Array.Empty<Guid>();
            public IOperationUndoScope? BeginUndo(Ctx context, Guid runId, string label) => null;
            public GroundingSummary? CaptureGrounding(Ctx context, GroundingMode mode, EffectSet? effects) => null;
            public long CurrentGeneration(Ctx context) => context.Generation;
            public void AdvanceGeneration(Ctx context) => context.Generation++;
            public void BeginInPlaceTracking(Ctx context) { }
            public bool HasInPlaceChanges(Ctx context) => false;
        }

        static ExecutionReport Run(TargetScope scope, long expectedGeneration)
        {
            var catalog = new OperationCatalog<Ctx>();
            TargetScopeSelector selector = scope == TargetScope.Host ? TargetScopeSelector.Host : TargetScopeSelector.RhinoDocument;
            catalog.Register<NoParameters, NoParameters>("touch", "1.0.0", selector, OperationMutability.Mutating,
                (_, p) => p);
            var host = new OperationHost<Ctx>(catalog, new Adapter());
            return host.Execute(new ExecutionRequest
            {
                RunId = Guid.NewGuid(),
                Kind = ExecutionKind.Operation,
                Scope = scope,
                OperationName = "touch",
                OperationVersion = "1.0.0",
                Parameters = new JObject(),
                ExpectedGeneration = expectedGeneration,
            }, CancellationToken.None);
        }

        [Fact]
        public void HostScope_TakesTheCurrentGeneration_WhenNoneIsSupplied()
        {
            Assert.True(Run(TargetScope.Host, 0).Success);
        }

        [Fact]
        public void HostScope_StillComparesAnExplicitGeneration()
        {
            Assert.True(Run(TargetScope.Host, 1).Success);
            Assert.Equal(SkillErrorCodes.TargetGenerationMismatch, Run(TargetScope.Host, 7).ErrorCode);
        }

        [Fact]
        public void DocumentScope_TakesTheCurrentGeneration_WhenNoneIsSupplied()
        {
            Assert.True(Run(TargetScope.RhinoDocument, 0).Success);
            Assert.True(Run(TargetScope.RhinoDocument, 1).Success);
            ExecutionReport stale = Run(TargetScope.RhinoDocument, 7);
            Assert.Equal(SkillErrorCodes.TargetGenerationMismatch, stale.ErrorCode);
            Assert.Equal(1, stale.TargetInfo!.TargetGeneration);
        }

        // —— Q2 / 9.2: KeepInputs is one envelope field ——

        [Fact]
        public void KeepInputs_IsOmittedOnTheWireWhenNotSupplied_SoExistingRequestsKeepTheirBytes()
        {
            Assert.DoesNotContain("KeepInputs", Transport.ControlJson.Serialize(new ExecutionRequest()), StringComparison.Ordinal);
            Assert.DoesNotContain("KeepInputs", Transport.ControlJson.Serialize(new SkillRunRequest()), StringComparison.Ordinal);

            string explicitFalse = Transport.ControlJson.Serialize(new ExecutionRequest { KeepInputs = false });
            Assert.Contains("\"KeepInputs\":false", explicitFalse, StringComparison.Ordinal);
            Assert.False(Transport.ControlJson.Deserialize<ExecutionRequest>(explicitFalse)!.KeepInputs);
            Assert.True(ExecutionRequest.DefaultKeepInputs);
        }

        [Fact]
        public void NoOperationParameterDto_CarriesKeepInputsAnyMore()
        {
            string[] offenders = OperationSources()
                .Where(file => Regex.IsMatch(file.Code, @"public\s+bool\??\s+KeepInputs\s*\{"))
                .Select(file => Path.GetFileName(file.Path))
                .ToArray();
            Assert.True(offenders.Length == 0,
                "KeepInputs is an envelope field (ExecutionRequest.KeepInputs); found as a parameter in: "
                    + string.Join(", ", offenders));
        }

        // —— V4 / H5 over the whole registry: the reviewed required set of every operation ——

        /// <summary>
        /// The top-level required fields each registered operation keeps after the 9.1 review, with why each is
        /// genuinely required. Every other registered operation SHALL have none. Keyed by name, not version, so a
        /// version bump alone does not churn it; a new or changed required field fails here until it is reviewed.
        /// Semantically optional fields are <c>Nullable</c>: edit operations treat omitted as unchanged, create
        /// operations as the host default (Q1).
        /// </summary>
        static readonly Dictionary<string, string[]> ReviewedRequired = new Dictionary<string, string[]>(StringComparer.Ordinal)
        {
            // Identity of the object or graph acted on.
            ["delete_object"] = new[] { "Id" },
            ["get_object_info"] = new[] { "Id" },
            ["get_object_attributes"] = new[] { "Id" },
            ["modify_object"] = new[] { "Id" },
            ["update_object_attributes"] = new[] { "Id" },
            ["gh_get_component_info"] = new[] { "InstanceId" },
            ["gh_update_component"] = new[] { "InstanceId" },
            ["gh_get_graph"] = new[] { "GraphId" },
            ["gh_clear_graph"] = new[] { "GraphId" },
            ["gh_mutate_graph"] = new[] { "GraphId" },
            ["extrude_curve"] = new[] { "CurveId" },
            ["split_curve"] = new[] { "CurveId" },
            ["sweep1"] = new[] { "RailId" },
            ["intersect_curves"] = new[] { "CurveA", "CurveB" },
            // Identity plus the port: there is no meaningful default port.
            ["gh_get_parameter_value"] = new[] { "InstanceId", "PortIndex" },
            ["gh_set_parameter_value"] = new[] { "InstanceId", "PortIndex" },
            ["gh_set_parameter_references"] = new[] { "InstanceId" },
            // The magnitude that defines the result; zero is refused by the handler, so it has no default.
            ["offset_curve"] = new[] { "CurveId", "Distance" },
            ["pipe"] = new[] { "RailId", "Radius" },
            // The primitive kind is what is being created.
            ["create_object"] = new[] { "Kind" },
            // Explicit opt-in to the code escape hatch; a default would defeat it.
            ["execute_rhinoscript_python_code"] = new[] { "HumanRequestedPython" },
            // Part of the exact-bytes identity of the definition being opened.
            ["gh_open_exact_definition"] = new[] { "ExpectedByteLength" },
            // Anchor facts are reported at an exact generation (host-integration 1.x): the observed generation is the
            // compare-and-swap token (Validate refuses <= 0), and the instance / component identities name the object.
            // None has a meaningful default. gh_prepare_preview has none: Fit is Nullable (omitted = frame, as in 1.0.0).
            ["gh_anchor_set"] = new[] { "InstanceGuid", "DocumentGeneration" },
            ["gh_anchor_resolve"] = new[] { "InstanceGuid", "ComponentGuid" },
            ["gh_anchor_rebind"] = new[] { "FromInstanceGuid", "ToInstanceGuid", "ComponentGuid", "DocumentGeneration" },
        };

        [Fact]
        public void EveryRegisteredOperation_RequiresExactlyItsReviewedFields()
        {
            IReadOnlyList<ScannedOperation> operations = ScanRegistrations();

            var problems = new List<string>();
            foreach (ScannedOperation operation in operations)
            {
                string[] expected = ReviewedRequired.TryGetValue(operation.Name, out string[]? listed)
                    ? listed.OrderBy(x => x, StringComparer.Ordinal).ToArray()
                    : Array.Empty<string>();
                string[] actual = operation.Required.OrderBy(x => x, StringComparer.Ordinal).ToArray();
                if (!expected.SequenceEqual(actual, StringComparer.Ordinal))
                {
                    problems.Add($"{operation.Name}@{operation.Version} ({operation.Parameters}): required "
                        + $"[{string.Join(", ", actual)}], reviewed [{string.Join(", ", expected)}]. A semantically "
                        + "optional value field must be Nullable (edit: omitted = unchanged; create: omitted = host default); "
                        + "a genuinely required one must be added to ReviewedRequired with its reason.");
                }
            }
            Assert.True(problems.Count == 0, string.Join("\n", problems));

            string[] stale = ReviewedRequired.Keys.Where(name => operations.All(o => o.Name != name)).ToArray();
            Assert.True(stale.Length == 0, "Reviewed but no longer registered: " + string.Join(", ", stale));
        }

        /// <summary>V4: no operation requires all of its fields unless it has exactly one — the target's identity.</summary>
        [Fact]
        public void NoOperationRequiresEveryFieldExceptSingleIdentityOperations()
        {
            string[] offenders = ScanRegistrations()
                .Where(o => o.FieldCount > 1 && o.Required.Count == o.FieldCount)
                .Select(o => o.Name)
                .ToArray();
            Assert.True(offenders.Length == 0, "Every field required: " + string.Join(", ", offenders));
        }

        /// <summary>
        /// V1 over the live registry, on Linux: load the built net8 host plugins and build their catalogs. Building a
        /// catalog runs <c>OperationCatalog.Register</c>'s required-versus-refused assertion for every registration,
        /// so a load is the registry-wide proof; the published required sets must also be the reviewed ones.
        /// Same precondition as <c>MultiTargetGuardTests</c>: the host projects must have been built
        /// (<c>dotnet build AiMo.Rhino -p:EnableWindowsTargeting=true</c>, likewise AiMo.Grasshopper).
        /// </summary>
        [Fact]
        public void TheLiveHostCatalogs_LoadAndPublishOnlyTheReviewedRequiredFields()
        {
            string output = Path.Combine(RepoLayout.DirectoryOf(RepoProject.Output), "net8");
            string home = Environment.GetEnvironmentVariable("HOME") ?? Environment.GetEnvironmentVariable("USERPROFILE") ?? "";
            string[] probe =
            {
                output,
                Path.Combine(home, ".nuget", "packages", "rhinocommon", "8.0.23304.9001", "lib", "net48"),
                Path.Combine(home, ".nuget", "packages", "grasshopper", "8.0.23304.9001", "lib", "net48"),
            };
            System.Reflection.Assembly? Resolve(object? sender, ResolveEventArgs e)
            {
                string name = new System.Reflection.AssemblyName(e.Name).Name ?? "";
                foreach (string directory in probe)
                    foreach (string extension in new[] { ".dll", ".rhp", ".gha" })
                    {
                        string candidate = Path.Combine(directory, name + extension);
                        if (File.Exists(candidate)) return System.Reflection.Assembly.LoadFrom(candidate);
                    }
                return null;
            }

            AppDomain.CurrentDomain.AssemblyResolve += Resolve;
            try
            {
                var problems = new List<string>();
                int total = 0;
                foreach ((string file, string type) in new[]
                         {
                             ("AiMo.Rhino.rhp", "AiMo.Rhino.Operations.RhinoOperations"),
                             ("AiMo.Grasshopper.gha", "AiMo.Grasshopper.Operations.GhOperations"),
                         })
                {
                    string path = Path.Combine(output, file);
                    Assert.True(File.Exists(path), $"No host build at {path}; build the host projects first (see summary).");
                    Type catalogOwner = System.Reflection.Assembly.LoadFrom(path).GetType(type, throwOnError: true)!;
                    object catalog = catalogOwner.GetProperty("Catalog",
                        System.Reflection.BindingFlags.Static | System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.NonPublic)!
                        .GetValue(null)!;
                    var described = (CapabilityCatalog)catalog.GetType().GetMethod("Describe")!.Invoke(catalog, null)!;
                    foreach (OperationDescriptor descriptor in described.Operations)
                    {
                        total++;
                        JToken? listed = JObject.Parse(descriptor.ParameterSchema)["required"];
                        string[] actual = listed == null ? Array.Empty<string>()
                            : listed.Values<string>().Select(x => x!).OrderBy(x => x, StringComparer.Ordinal).ToArray();
                        string[] expected = ReviewedRequired.TryGetValue(descriptor.Name, out string[]? reviewed)
                            ? reviewed.OrderBy(x => x, StringComparer.Ordinal).ToArray() : Array.Empty<string>();
                        if (!expected.SequenceEqual(actual, StringComparer.Ordinal))
                        {
                            problems.Add($"{descriptor.Key}: publishes [{string.Join(", ", actual)}], reviewed [{string.Join(", ", expected)}]");
                        }
                    }
                }
                Assert.True(total >= 87, $"Only {total} live operations."); // 87 after host-integration 9.3 / 9.4
                Assert.True(problems.Count == 0, string.Join("\n", problems));
            }
            finally
            {
                AppDomain.CurrentDomain.AssemblyResolve -= Resolve;
            }
        }

        /// <summary>Anti-vacuity: the scan must find every registration and every parameter DTO.</summary>
        [Fact]
        public void TheRegistryScan_SeesTheWholeCatalog()
        {
            IReadOnlyList<ScannedOperation> operations = ScanRegistrations();
            Assert.True(operations.Count >= 88, $"Only {operations.Count} registrations scanned."); // 87 host + gh_scan_gh_folder
            Assert.Contains(operations, o => o.Name == "create_object" && o.FieldCount >= 5);
            Assert.Contains(operations, o => o.Name == "gh_scan_gh_folder");
        }

        // —— source scan ——

        sealed record ScannedOperation(string Name, string Version, string Parameters, IReadOnlyList<string> Required, int FieldCount);

        static readonly string[] ValueTypes =
        {
            "bool", "int", "long", "double", "float", "decimal", "Guid", "DateTime", "DateTimeOffset",
        };

        static IEnumerable<(string Path, string Code)> OperationSources() =>
            new[]
            {
                Path.Combine(RepoLayout.DirectoryOf(RepoProject.Rhino), "Operations"),
                Path.Combine(RepoLayout.DirectoryOf(RepoProject.Grasshopper), "Operations"),
                RepoLayout.DirectoryOf(RepoProject.GhArchive),
            }
            .SelectMany(directory => Directory.EnumerateFiles(directory, "*.cs", SearchOption.TopDirectoryOnly))
            .OrderBy(x => x, StringComparer.Ordinal)
            .Select(path => (path, File.ReadAllText(path)));

        static IEnumerable<(string Path, string Code)> TypeSources() =>
            new[] { RepoProject.Rhino, RepoProject.Grasshopper, RepoProject.GhArchive, RepoProject.Operations, RepoProject.Contracts, RepoProject.Canvas }
                .Select(RepoLayout.DirectoryOf)
                .SelectMany(directory => Directory.EnumerateFiles(directory, "*.cs", SearchOption.AllDirectories))
                .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}", StringComparison.Ordinal)
                    && !path.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}", StringComparison.Ordinal))
                .OrderBy(x => x, StringComparer.Ordinal)
                .Select(path => (path, File.ReadAllText(path)));

        static IReadOnlyList<ScannedOperation> ScanRegistrations()
        {
            var valueTypeNames = new HashSet<string>(ValueTypes, StringComparer.Ordinal);
            foreach ((string _, string code) in TypeSources())
            {
                foreach (Match declared in Regex.Matches(code, @"\b(?:enum|struct)\s+(\w+)"))
                {
                    valueTypeNames.Add(declared.Groups[1].Value);
                }
            }

            var registration = new Regex(
                @"Add<\s*(?<parameters>[\w.]+)\s*,\s*[\w.\[\]]+\s*>\(\s*""(?<name>[a-z0-9_]+)""\s*,\s*""(?<version>[^""]+)""");
            var result = new List<ScannedOperation>();
            (string Path, string Code)[] sources = OperationSources().ToArray();
            // Parameter classes shared with Linux-testable code live in AiMo.Operations, not beside the registration.
            (string Path, string Code)[] declarations = sources.Concat(TypeSources()).ToArray();
            foreach ((string path, string code) in sources)
            {
                foreach (Match match in registration.Matches(code))
                {
                    string qualified = match.Groups["parameters"].Value;
                    string typeName = qualified.Split('.').Last();
                    string? owner = qualified.Contains('.') ? qualified.Split('.')[0] : null;
                    string body = ClassBody(declarations, path, owner, typeName)
                        ?? throw new InvalidOperationException($"{match.Groups["name"].Value}: class {qualified} not found.");
                    var fields = Regex.Matches(body, @"public\s+(?<type>[\w.<>\[\]?, ]+?)\s+(?<field>\w+)\s*\{\s*get;\s*set;\s*\}")
                        .Select(m => (Type: m.Groups["type"].Value.Trim(), Field: m.Groups["field"].Value))
                        .ToArray();
                    string[] required = fields
                        .Where(f => !f.Type.EndsWith("?", StringComparison.Ordinal) && valueTypeNames.Contains(f.Type.Split('.').Last()))
                        .Select(f => f.Field)
                        .ToArray();
                    result.Add(new ScannedOperation(match.Groups["name"].Value, match.Groups["version"].Value, qualified, required, fields.Length));
                }
            }
            return result;
        }

        /// <summary>The direct members of <c>class typeName</c>: same file first, then the owner's file, then anywhere.</summary>
        static string? ClassBody((string Path, string Code)[] sources, string registeringFile, string? owner, string typeName)
        {
            IEnumerable<(string Path, string Code)> ordered = sources
                .OrderBy(s => s.Path == registeringFile ? 0 : owner != null && Path.GetFileNameWithoutExtension(s.Path) == owner ? 1 : 2);
            foreach ((string _, string code) in ordered)
            {
                Match declaration = Regex.Match(code, @"\bclass\s+" + Regex.Escape(typeName) + @"\b");
                if (!declaration.Success) continue;
                string body = Block(code, code.IndexOf('{', declaration.Index));
                // Strip nested type bodies so only this class's own properties are read.
                Match nested;
                while ((nested = Regex.Match(body, @"\b(?:class|struct|enum)\s+\w+[^{;]*\{")).Success)
                {
                    int open = nested.Index + nested.Length - 1;
                    body = body.Remove(nested.Index, Block(body, open).Length + (open - nested.Index) + 2);
                }
                return body;
            }
            return null;
        }

        /// <summary>The text between the brace at <paramref name="open"/> and its match (exclusive).</summary>
        static string Block(string text, int open)
        {
            int depth = 0;
            for (int i = open; i < text.Length; i++)
            {
                if (text[i] == '{') depth++;
                else if (text[i] == '}' && --depth == 0) return text.Substring(open + 1, i - open - 1);
            }
            throw new InvalidOperationException("Unbalanced braces.");
        }
    }
}
