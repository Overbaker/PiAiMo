// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text;
using AiMo.Compile.Service;
using AiMo.TestSupport;

namespace AiMo.Compile.Tests
{
    /// <summary>
    /// 候选编译检查：把 worker 交付前那一道"能不能编"挡在云端，而不是等父代理走一圈宿主才发现。
    /// 这里只验"编译器怎么答"，**不验几何是否正确** —— 后者要真机。
    /// </summary>
    public sealed class CandidateCompilerTests
    {
        static string ReferenceDirectory()
        {
            string package = Environment.GetEnvironmentVariable("PkgRhinoCommon")
                ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nuget", "packages", "rhinocommon", "8.0.23304.9001");
            string source = Path.Combine(package, "lib", "net48");
            string directory = Path.Combine(Path.GetTempPath(), "aimo-candidate-refs-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(directory);
            foreach (string name in CandidateCompiler.RequiredReferences)
                File.Copy(Path.Combine(source, name), Path.Combine(directory, name));
            return directory;
        }

        const string Good = """
            using System.Collections.Generic; using Rhino.Geometry;
            public static class Candidate {
              public static List<Brep> BuildA1(double tol) {
                var box = new Box(Plane.WorldXY, new Interval(0, 1), new Interval(0, 1), new Interval(0, 2)).ToBrep();
                return new List<Brep> { box };
              }
            }
            """;

        /// <summary>真机上 gemini 候选最常见的死法：API 存在但挂在错的类型上。</summary>
        const string WrongType = """
            using System.Collections.Generic; using Rhino.Geometry;
            public static class Candidate {
              public static List<Brep> Bad() {
                var brep = Brep.CreateFromBox(new BoundingBox(0, 0, 0, 1, 1, 1));
                brep.HealNakedEdges(0.01);
                return new List<Brep> { brep };
              }
            }
            """;

        [Theory]
        [InlineData("using Grasshopper.Kernel; public class C {}")]
        [InlineData("using GH_IO.NonexistentNamespace; public class C {}")]
        [InlineData("public static class C { public static object F() => Grasshopper.Instances.ActiveCanvas; }")]
        [InlineData("public class C { public global::Grasshopper.Kernel.GH_Document F; }")]
        [InlineData("public class C { public global::GH_IO.MissingType F; }")]
        public void RhinoGhCompileDiagnosticsGiveRoutingAdvice(string source)
        {
            string directory = ReferenceDirectory();
            try
            {
                var result = new CandidateCompiler(directory).Compile(source, "CSharpCode", CancellationToken.None);
                Assert.Equal("errors", result.Validation);
                Assert.Contains(result.Diagnostics, d => d.Code == "gh_types_in_rhino_lane"
                    && d.Message.Contains("GH native operations") && d.Message.Contains("GhCode"));
            }
            finally { Directory.Delete(directory, true); }
        }

        [Fact]
        public void AValidCandidateCompilesAndReportsTheReferencesItUsed()
        {
            string directory = ReferenceDirectory();
            try
            {
                var compiler = new CandidateCompiler(directory);
                Assert.True(compiler.Ready);
                var result = compiler.Compile(Good, CancellationToken.None);
                Assert.Equal("compiled", result.Validation);
                Assert.Empty(result.Diagnostics.Where(d => d.IsError));
                Assert.Null(result.Reason);
                foreach (string name in CandidateCompiler.RequiredReferences) Assert.True(result.References.ContainsKey(name));
            }
            finally { Directory.Delete(directory, true); }
        }

        [Fact]
        public void AWrongTypeCallIsReportedWithItsPositionAndCode()
        {
            string directory = ReferenceDirectory();
            try
            {
                var result = new CandidateCompiler(directory).Compile(WrongType, CancellationToken.None);
                Assert.Equal("errors", result.Validation);
                var error = Assert.Single(result.Diagnostics.Where(d => d.Code == "CS1061"));
                Assert.True(error.IsError);
                Assert.Equal(5, error.Line);
                Assert.True(error.Column > 0);
                Assert.Contains("HealNakedEdges", error.Message);
            }
            finally { Directory.Delete(directory, true); }
        }

        /// <summary>引用集缺一块就没有"同源"可言：照实说 not_run，不许降级成一个宽松的通过。</summary>
        [Fact]
        public void AMissingReferenceMakesEveryCheckNotRunRatherThanLenient()
        {
            string directory = ReferenceDirectory();
            try
            {
                File.Delete(Path.Combine(directory, "Rhino.UI.dll"));
                var compiler = new CandidateCompiler(directory);
                Assert.False(compiler.Ready);
                var result = compiler.Compile(Good, CancellationToken.None);
                Assert.Equal("not_run", result.Validation);
                Assert.Equal("reference_missing:Rhino.UI.dll", result.Reason);
                Assert.Empty(result.Diagnostics);
            }
            finally { Directory.Delete(directory, true); }
        }

        [Fact]
        public void AnOversizedCandidateIsRefusedBeforeCompiling()
        {
            string directory = ReferenceDirectory();
            try
            {
                string huge = Good + "\n// " + new string('x', CandidateCompiler.MaxSourceBytes);
                var result = new CandidateCompiler(directory).Compile(huge, CancellationToken.None);
                Assert.Equal("not_run", result.Validation);
                Assert.Equal("source_too_large", result.Reason);
            }
            finally { Directory.Delete(directory, true); }
        }

        // —— GhCode lane（真机 run 1580d00f：GhCode 候选一律 lane_not_supported，CS0029 拖到宿主才暴露）——

        /// <summary>顶层是 Rhino lane 的引用与脚本基链；gh/ 放 Grasshopper 与 AiMo.Grasshopper。</summary>
        static string? GrasshopperReferenceDirectory()
        {
            // 分发目录是本机构建产物（.gitignore），路径经 RepoLayout 解析，不写死目录名。
            string output = RepoLayout.PathOf(RepoProject.Output, "net8");
            string gha = Path.Combine(output, RepoLayout.AssemblyName(RepoProject.Grasshopper) + ".gha");
            string[] chain = { RepoLayout.AssemblyName(RepoProject.Core) + ".dll", RepoLayout.AssemblyName(RepoProject.Contracts) + ".dll" };
            string package = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nuget", "packages", "grasshopper", "8.0.23304.9001", "lib", "net48");
            if (!File.Exists(gha) || chain.Any(name => !File.Exists(Path.Combine(output, name))) || !Directory.Exists(package)) return null;
            string directory = ReferenceDirectory();
            foreach (string name in chain) File.Copy(Path.Combine(output, name), Path.Combine(directory, name));
            string gh = Directory.CreateDirectory(Path.Combine(directory, CandidateCompiler.GrasshopperDirectory)).FullName;
            File.Copy(Path.Combine(package, "Grasshopper.dll"), Path.Combine(gh, "Grasshopper.dll"));
            File.Copy(Path.Combine(package, "GH_IO.dll"), Path.Combine(gh, "GH_IO.dll"));
            File.Copy(gha, Path.Combine(gh, CandidateCompiler.GrasshopperReferences[2]));
            return directory;
        }

        const string GhTemplate = """
            using System.Collections.Generic; using AiMoCore; using Rhino.Geometry;
            public class Script_Instance : GHCSharpScriptInstance {
              public override void SolveInstance() {
                double scale={{aimo:height_scale}};
                bool bake={{aimo:bake_output}};
                var boxes=new List<Brep>{ new Box(Plane.WorldXY,new Interval(0,1),new Interval(0,1),new Interval(0,scale)).ToBrep() };
                Result=new {Count=boxes.Count,Bake=bake};
              }
            }
            """;

        [Fact]
        public void WithoutGrasshopperReferencesGhCodeIsNotRunAndTheRhinoLaneIsUnchanged()
        {
            string directory = ReferenceDirectory();
            try
            {
                var compiler = new CandidateCompiler(directory);
                Assert.Equal(new[] { "CSharpCode" }, compiler.Lanes);
                var gh = compiler.Compile(Good, "GhCode", CancellationToken.None);
                Assert.Equal("not_run", gh.Validation);
                Assert.Equal("reference_missing:gh/Grasshopper.dll", gh.Reason);
                Assert.Equal("compiled", compiler.Compile(Good, "CSharpCode", CancellationToken.None).Validation);
                Assert.Equal("lane_not_supported:Python", compiler.Compile(Good, "Python", CancellationToken.None).Reason);
            }
            finally { Directory.Delete(directory, true); }
        }

        [Fact]
        public void ParameterPlaceholdersAreCheckedAsDefaultsAndTheirLinesCannotFailTheCandidate()
        {
            string directory = ReferenceDirectory();
            try
            {
                const string template = """
                    using Rhino.Geometry;
                    public static class Candidate {
                      public static Brep Build() {
                        double height={{aimo:height}};
                        return new Box(Plane.WorldXY,new Interval(0,1),new Interval(0,1),new Interval(0,System.Math.Max({{aimo:height}},1))).ToBrep();
                      }
                    }
                    """;
                var compiler = new CandidateCompiler(directory);
                Assert.Equal("compiled", compiler.Compile(template, CancellationToken.None).Validation);
                var wrong = compiler.Compile(template.Replace("double height={{aimo:height}};", "double height={{aimo:height}};\n    string text=height;"), CancellationToken.None);
                Assert.Equal("errors", wrong.Validation);
                Assert.Contains(wrong.Diagnostics, d => d.Code == "CS0029" && d.Line == 5);
            }
            finally { Directory.Delete(directory, true); }
        }

        [Fact]
        public void AGhCandidateAssigningAnAnonymousTypeToResultIsCaughtBeforeTheHost()
        {
            string? directory = GrasshopperReferenceDirectory();
            // AiMoOutput/net8 是本机构建产物（.gitignore）；没有它就没有同源的 AiMo.Grasshopper 可对。
            if (directory is null) return;
            try
            {
                var compiler = new CandidateCompiler(directory);
                Assert.Equal(new[] { "CSharpCode", "GhCode" }, compiler.Lanes);
                var result = compiler.Compile(GhTemplate, "GhCode", CancellationToken.None);
                Assert.Equal("errors", result.Validation);
                var error = Assert.Single(result.Diagnostics.Where(d => d.IsError));
                Assert.Equal("CS0029", error.Code);
                Assert.Equal(7, error.Line);
                var fixedTemplate = GhTemplate.Replace("Result=new {Count=boxes.Count,Bake=bake};", "Result=ScriptReturnValue.None;");
                Assert.Equal("compiled", compiler.Compile(fixedTemplate, "GhCode", CancellationToken.None).Validation);
            }
            finally { Directory.Delete(directory, true); }
        }

        /// <summary>只 Emit 到内存流：编译一个候选不该在进程工作目录里留下任何东西。</summary>
        [Fact]
        public void CompilingWritesNothingToTheWorkingDirectory()
        {
            string directory = ReferenceDirectory();
            string work = Directory.GetCurrentDirectory();
            var before = Directory.GetFileSystemEntries(work).ToHashSet(StringComparer.Ordinal);
            try
            {
                var compiler = new CandidateCompiler(directory);
                compiler.Compile(Good, CancellationToken.None);
                compiler.Compile(WrongType, CancellationToken.None);
                Assert.Equal(before, Directory.GetFileSystemEntries(work).ToHashSet(StringComparer.Ordinal));
            }
            finally { Directory.Delete(directory, true); }
        }
    }
}
