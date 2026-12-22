// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text;
using AiMo.Common.Diagnostics;
using Newtonsoft.Json.Linq;

namespace AiMo.Common.Tests
{
    public sealed class DiagnosticsTests : IDisposable
    {
        readonly string directory = Path.Combine(Path.GetTempPath(), "aimo-diagnostics-" + Guid.NewGuid().ToString("N"));

        public DiagnosticsTests() { Directory.CreateDirectory(directory); }
        public void Dispose() { Directory.Delete(directory, true); }

        [Fact]
        public void SharedRedactionCasesMatch()
        {
            var root = new DirectoryInfo(AppContext.BaseDirectory);
            while (root != null && !File.Exists(Path.Combine(root.FullName, "AiMo.sln"))) root = root.Parent;
            Assert.NotNull(root);
            var fixture = JObject.Parse(File.ReadAllText(Path.Combine(root!.FullName, "TestSupport", "diagnostics-redaction-cases.json")));
            string home = fixture.Value<string>("home")!;
            Assert.Equal(DiagnosticsRedactor.Marker, fixture.Value<string>("marker"));
            foreach (var item in fixture["cases"]!)
            {
                string actual = DiagnosticsRedactor.Redact(item.Value<string>("input")!, home);
                Assert.True(item.Value<string>("expected") == actual, item.Value<string>("name") + ": " + actual);
            }
        }

        [Fact]
        public void RedactionCountsChangesAndIsIdempotent()
        {
            string redacted = DiagnosticsRedactor.Redact("Cookie: session=abc\nopened C:\\Users\\alice\\x", @"C:\Users\alice", out int count);
            Assert.Equal(2, count);
            Assert.Equal(redacted, DiagnosticsRedactor.Redact(redacted, @"C:\Users\alice", out int repeated));
            Assert.Equal(0, repeated);
        }

        [Fact]
        public void JsonEscapedProfilePathsAreRedactedWithoutChangingNearbyProfiles()
        {
            string text = "{\"path\":\"C:\\\\Users\\\\alice\\\\Documents\\\\site.3dm\"}";
            string redacted = DiagnosticsRedactor.Redact(text, @"C:\Users\alice");
            Assert.Equal(@"%USERPROFILE%\Documents\site.3dm", JObject.Parse(redacted).Value<string>("path"));
            Assert.Equal(@"C:\Users\alice-other\x", DiagnosticsRedactor.Redact(@"C:\Users\alice-other\x", @"C:\Users\alice"));
        }

        [Fact]
        public void CredentialObjectsArraysAndNonStringValuesAreRemoved()
        {
            string text = "{\"credentials\":{\"nested\":\"secret\",\"values\":[1,2]},\"password\":123,\"deviceId\":\"d-1\",\"access_token\":[\"a\",\"b\"]}";
            var redacted = JObject.Parse(DiagnosticsRedactor.Redact(text, "", out int count));
            Assert.Equal(DiagnosticsRedactor.Marker, redacted.Value<string>("credentials"));
            Assert.Equal(DiagnosticsRedactor.Marker, redacted.Value<string>("password"));
            Assert.Equal(DiagnosticsRedactor.Marker, redacted.Value<string>("access_token"));
            Assert.Equal("d-1", redacted.Value<string>("deviceId"));
            Assert.Equal(3, count);
        }

        [Fact]
        public void RedactingHeadersAndTicketsInJsonStringsPreservesValidJson()
        {
            string text = "{\"message\":\"Cookie: session=\\\"secret\\\"; theme=dark\",\"url\":\"https://example/?ticket=secret&part=2\"}";
            var redacted = JObject.Parse(DiagnosticsRedactor.Redact(text, ""));
            Assert.Equal("Cookie: " + DiagnosticsRedactor.Marker, redacted.Value<string>("message"));
            Assert.Equal("https://example/?ticket=[redacted]&part=2", redacted.Value<string>("url"));
        }

        [Fact]
        public void WriterAppendsAcrossRestarts()
        {
            new RollingLogWriter(directory, "launcher").Write("first");
            new RollingLogWriter(directory, "launcher").Write("second");
            Assert.Equal(new[] { "first", "second" }, File.ReadAllLines(Path.Combine(directory, "launcher.log")));
        }

        [Fact]
        public void RotationPreservesNewestLinesWithinEveryFileLimit()
        {
            int limit = Encoding.UTF8.GetByteCount("row-000" + Environment.NewLine);
            var writer = new RollingLogWriter(directory, "launcher", limit);
            for (int i = 0; i < 20; i++) writer.Write("row-" + i.ToString("D3"));
            Assert.Equal(5, Directory.GetFiles(directory).Length);
            Assert.All(Directory.GetFiles(directory), path => Assert.True(new FileInfo(path).Length <= limit));
            Assert.Equal("row-019", File.ReadAllLines(Path.Combine(directory, "launcher.log"))[0]);
            Assert.Equal("row-015", File.ReadAllLines(Path.Combine(directory, "launcher.log.4"))[0]);
            Assert.Equal(0, writer.DroppedWrites);
        }

        [Fact]
        public void ConcurrentLinesAreSerialized()
        {
            var writer = new RollingLogWriter(directory, "launcher");
            Parallel.For(0, 100, i => writer.Write("row-" + i));
            string[] lines = File.ReadAllLines(Path.Combine(directory, "launcher.log"));
            Assert.Equal(100, lines.Length);
            Assert.Equal(100, lines.Distinct().Count());
            Assert.Equal(0, writer.DroppedWrites);
        }

        [Fact]
        public void UnwritableDirectoryAndOversizedLinesAreCountedWithoutThrowing()
        {
            string file = Path.Combine(directory, "not-a-directory");
            File.WriteAllText(file, "block");
            var blocked = new RollingLogWriter(file, "launcher");
            blocked.Write("failed");
            Assert.Equal(1, blocked.DroppedWrites);
            var limited = new RollingLogWriter(directory, "launcher", 4);
            limited.Write("too large");
            Assert.Equal(1, limited.DroppedWrites);
            Assert.False(File.Exists(Path.Combine(directory, "launcher.log")));
        }

        [Fact]
        public void PlanPrefersNewestAndSkipsFilesThatExceedRemainingBudget()
        {
            DateTime now = DateTime.UtcNow;
            var files = new[]
            {
                new CandidateFile("old.log", "old.log", 7, now.AddDays(-1)),
                new CandidateFile("small.log", "small.log", 2, now.AddDays(-2)),
                new CandidateFile("new.log", "new.log", 8, now),
            };
            var plan = DiagnosticsBundlePlan.Create(files, new DiagnosticsBudget(10, 10));
            Assert.Equal(new[] { "new.log", "old.log", "small.log" }, plan.Select(entry => entry.Path));
            Assert.Equal(new[] { DiagnosticsAction.Include, DiagnosticsAction.SkippedBudget, DiagnosticsAction.Include }, plan.Select(entry => entry.Action));
            Assert.Equal(10, plan.Sum(entry => entry.Bytes));
        }

        [Fact]
        public void DumpsAndListOnlySourcesNeverConsumeBudget()
        {
            var files = new[]
            {
                new CandidateFile("Rhino.exe.1.DMP", "dump", 1000, DateTime.UtcNow),
                new CandidateFile("listed.txt", "listed", 1000, DateTime.UtcNow, false),
            };
            var plan = DiagnosticsBundlePlan.Create(files, new DiagnosticsBudget(0, 10));
            Assert.All(plan, entry => { Assert.Equal(DiagnosticsAction.ListOnly, entry.Action); Assert.Equal(0, entry.Bytes); });
        }

        [Fact]
        public void LargeFilesHaveTenMiBTailPlanByDefault()
        {
            var plan = DiagnosticsBundlePlan.Create(new[] { new CandidateFile("large.log", "large.log", 12 * 1024 * 1024, DateTime.UtcNow) }, new DiagnosticsBudget());
            Assert.Equal(DiagnosticsAction.Truncate, plan[0].Action);
            Assert.Equal(10 * 1024 * 1024, plan[0].Bytes);
        }

        [Fact]
        public void OversizedStructuredReportsAreListedRatherThanCut()
        {
            var files = new[]
            {
                new CandidateFile("report.xml", "report.xml", 12, DateTime.UtcNow),
                new CandidateFile("launcher.log.2", "launcher.log.2", 12, DateTime.UtcNow.AddMinutes(-1)),
            };
            var plan = DiagnosticsBundlePlan.Create(files, new DiagnosticsBudget(100, 10));
            Assert.Equal(new[] { DiagnosticsAction.ListOnly, DiagnosticsAction.Truncate }, plan.Select(entry => entry.Action));
        }

        [Fact]
        public void DefaultTotalBudgetIsFiftyMiB()
        {
            var files = Enumerable.Range(0, 6).Select(i => new CandidateFile(i + ".log", i + ".log", 10 * 1024 * 1024, DateTime.UtcNow.AddMinutes(-i))).ToArray();
            var plan = DiagnosticsBundlePlan.Create(files, new DiagnosticsBudget());
            Assert.Equal(50 * 1024 * 1024, plan.Sum(entry => entry.Bytes));
            Assert.Equal(DiagnosticsAction.SkippedBudget, plan[5].Action);
        }

        [Fact]
        public void ManifestRecordsMissingSourcesAndEscapesAllJsonStrings()
        {
            var manifest = new DiagnosticsManifest();
            manifest.UnavailableSources.Add(new DiagnosticsUnavailableSource("Rhino\n\"8\"", "directory_missing"));
            manifest.Files.Add(new DiagnosticsManifestFile
            {
                Path = "C:\\Users\\profile\\a\t\u0001.log", ArchiveName = "logs/a.log",
                Size = 12, IncludedBytes = 10, Action = DiagnosticsAction.Truncate,
                Truncated = true, Redactions = 2, LastWriteTimeUtc = DateTime.UtcNow,
            });
            var json = JObject.Parse(manifest.ToJson());
            Assert.Equal("directory_missing", json["unavailableSources"]![0]!.Value<string>("reason"));
            Assert.Equal("Rhino\n\"8\"", json["unavailableSources"]![0]!.Value<string>("source"));
            Assert.Equal(manifest.Files[0].Path, json["files"]![0]!.Value<string>("path"));
            Assert.True(json["files"]![0]!.Value<bool>("truncated"));
            Assert.Equal(2, json["files"]![0]!.Value<int>("redactions"));
        }

        [Fact]
        public void RhinoCandidateDataCoversBothVersionsAndDumpsAreListOnly()
        {
            Assert.Equal(TimeSpan.FromDays(14), DiagnosticsSources.Window);
            Assert.Contains(DiagnosticsSources.Rhino, source => source.PathTemplate.EndsWith(@"Rhinoceros\7.0"));
            Assert.Contains(DiagnosticsSources.Rhino, source => source.PathTemplate.EndsWith(@"Rhinoceros\8.0"));
            Assert.All(DiagnosticsSources.Rhino.Where(source => source.Glob.EndsWith(".dmp")), source => Assert.False(source.Include));
            Assert.Equal(2, DiagnosticsSources.Rhino.Count(source => source.Glob == "Report.wer"));
        }
    }
}
