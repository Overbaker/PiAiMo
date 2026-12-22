// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO;
using AiMo.Common.Grasshopper;
using AiMo.Compile.CodeScripts;
using AiMo.Compile.Mode;
using Xunit;

namespace AiMo.Compile.Tests
{
    /// <summary>
    /// 「双击电池打开哪份脚本」的判定。
    ///
    /// 这条判定先前住在 <c>ScriptSource</c> 的构造函数里、靠调用方传对一个可选参数才生效 ——
    /// 2026-09 的重构漏传了它,于是每次双击都拿到随机示例而不是电池里的代码,且**没有任何测试会红**。
    /// 判定搬出来的意义就在这:它现在有主,而且这些用例会在它再次失效时报警。
    /// </summary>
    public class GhEditorStartupTests
    {
        static GhScriptPackageReader Fails(string error) =>
            (string _, out GhScriptPackage package, out string err) =>
            {
                package = new GhScriptPackage();
                err = error;
                return false;
            };

        static GhScriptPackageReader Returns(GhScriptPackage value) =>
            (string _, out GhScriptPackage package, out string err) =>
            {
                package = value;
                err = "";
                return true;
            };

        [Fact]
        public void RhinoLaneAlwaysGetsExample()
        {
            GhEditorStartupPlan plan = GhEditorStartup.Resolve(
                ScriptComplileMode.RhinoScript, "/tmp/whatever.GHScriptSource", Returns(new GhScriptPackage
                {
                    Mains = new[] { "Print(\"hi\");" },
                }));

            Assert.Equal(GhEditorStartupKind.Example, plan.Kind);
        }

        [Fact]
        public void NoHandoffPathGetsExample()
        {
            GhEditorStartupPlan plan = GhEditorStartup.Resolve(ScriptComplileMode.GrasshopperScript, "");

            Assert.Equal(GhEditorStartupKind.Example, plan.Kind);
            Assert.Equal("", plan.HandoffPath);
        }

        [Fact]
        public void MissingHandoffFileFailsVisiblyWithPath()
        {
            string missing = Path.Combine(Path.GetTempPath(), "aimo-no-such-" + Guid.NewGuid() + ".GHScriptSource");

            GhEditorStartupPlan plan = GhEditorStartup.Resolve(ScriptComplileMode.GrasshopperScript, missing);

            // 关键:**不是** Example。电池说了它交接了,读不到就得说出来。
            Assert.Equal(GhEditorStartupKind.HandoffFailed, plan.Kind);
            Assert.Equal(missing, plan.HandoffPath);
            Assert.NotEqual("", plan.Error);
        }

        [Fact]
        public void MalformedHandoffFileFailsVisibly()
        {
            string path = Path.Combine(Path.GetTempPath(), "aimo-bad-" + Guid.NewGuid() + ".GHScriptSource");
            File.WriteAllText(path, "{ this is not json");
            try
            {
                GhEditorStartupPlan plan = GhEditorStartup.Resolve(ScriptComplileMode.GrasshopperScript, path);

                Assert.Equal(GhEditorStartupKind.HandoffFailed, plan.Kind);
                Assert.Equal(path, plan.HandoffPath);
                Assert.NotEqual("", plan.Error);
                Assert.Null(plan.Package);
            }
            finally
            {
                File.Delete(path);
            }
        }

        [Fact]
        public void EmptyPackageIsBlankBatteryNotExample()
        {
            GhEditorStartupPlan plan = GhEditorStartup.Resolve(
                ScriptComplileMode.GrasshopperScript, "handoff", Returns(new GhScriptPackage()));

            Assert.Equal(GhEditorStartupKind.Blank, plan.Kind);
            Assert.Equal("handoff", plan.HandoffPath);
            Assert.Equal("", plan.Error);
        }

        [Fact]
        public void UsingsAloneDoNotCountAsScript()
        {
            // 空骨架本来就带一组默认 using;拿它判"有脚本"会把刚放下的电池误判成有代码。
            GhEditorStartupPlan plan = GhEditorStartup.Resolve(
                ScriptComplileMode.GrasshopperScript, "handoff", Returns(new GhScriptPackage
                {
                    Usings = new[] { "using System;" },
                    Mains = new[] { "", "   " },
                }));

            Assert.Equal(GhEditorStartupKind.Blank, plan.Kind);
        }

        [Theory]
        [InlineData("main")]
        [InlineData("function")]
        [InlineData("class")]
        public void AnyNonEmptyCodeSectionIsBatteryScript(string section)
        {
            GhScriptPackage package = new GhScriptPackage();
            string[] code = { "// real code" };
            switch (section)
            {
                case "main": package.Mains = code; break;
                case "function": package.Functions = code; break;
                case "class": package.Classes = code; break;
            }

            GhEditorStartupPlan plan = GhEditorStartup.Resolve(
                ScriptComplileMode.GrasshopperScript, "handoff", Returns(package));

            Assert.Equal(GhEditorStartupKind.BatteryScript, plan.Kind);
            Assert.Same(package, plan.Package);
        }

        [Fact]
        public void ReaderErrorTextReachesThePlan()
        {
            GhEditorStartupPlan plan = GhEditorStartup.Resolve(
                ScriptComplileMode.GrasshopperScript, "handoff", Fails("pipe went away"));

            Assert.Equal(GhEditorStartupKind.HandoffFailed, plan.Kind);
            Assert.Contains("pipe went away", plan.Error);
        }

        [Fact]
        public void RealFileRoundTripsThroughReadFromDisk()
        {
            string path = Path.Combine(Path.GetTempPath(), "aimo-ok-" + Guid.NewGuid() + ".GHScriptSource");
            GhScriptPackageIO.Write(path, new GhScriptPackage
            {
                Usings = new[] { "using Rhino;" },
                Mains = new[] { "GetItem<double>(\"t\", out double t);" },
                DisplayLabel = "probe",
            });
            try
            {
                GhEditorStartupPlan plan = GhEditorStartup.Resolve(ScriptComplileMode.GrasshopperScript, path);

                Assert.Equal(GhEditorStartupKind.BatteryScript, plan.Kind);
                Assert.Equal("probe", plan.Package!.DisplayLabel);
                Assert.Equal(new[] { "GetItem<double>(\"t\", out double t);" }, plan.Package!.Mains);
            }
            finally
            {
                File.Delete(path);
            }
        }
    }
}
