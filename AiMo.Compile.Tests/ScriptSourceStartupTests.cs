// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Linq;
using AiMo.Common.Grasshopper;
using AiMo.Compile.CodeScripts;
using AiMo.Compile.Mode;
using Xunit;

namespace AiMo.Compile.Tests
{
    /// <summary>
    /// 启动计划如何落成脚本内容。与 <see cref="GhEditorStartupTests"/> 分工:那边钉"判成什么",这边钉"填成什么"。
    /// </summary>
    public class ScriptSourceStartupTests
    {
        static ScriptSource Build(GhEditorStartupPlan plan) =>
            new ScriptSource(ScriptComplileMode.GrasshopperScript, null, plan, langInCN: false);

        [Fact]
        public void BatteryScriptPlanFillsEverySection()
        {
            GhScriptPackage package = new GhScriptPackage
            {
                Usings = new[] { "using Grasshopper;" },
                Mains = new[] { "GetItem<double>(\"t\", out double t);", "SetItem(\"r\", t * 2);" },
                Functions = new[] { "double Twice(double v) => v * 2;" },
                Classes = new[] { "public class Helper { }" },
                ExternalReferences = new[] { "/tmp/some.dll" },
                DisplayLabel = "probe",
            };

            ScriptSource source = Build(GhEditorStartupPlan.BatteryScript(package, "handoff"));

            Assert.Equal(package.Mains, source.MainCode.Lines);
            Assert.Equal(package.Functions, source.AdditionalFunctionCode.Lines);
            Assert.Equal(package.Classes, source.AdditionalClassCode.Lines);
            Assert.Contains("/tmp/some.dll", source.ReferenceFiles);
            Assert.Equal("probe", source.DisplayLabel);
            Assert.Equal(ScriptComplileMode.GrasshopperScript, source.ScriptsMode);
            Assert.Contains("using Grasshopper;", source.GetUsingsCode());
        }

        [Fact]
        public void BlankPlanLeavesAllThreeCodeSectionsEmpty()
        {
            ScriptSource source = Build(GhEditorStartupPlan.BlankBattery("handoff"));

            Assert.True(source.IsEmpty);
            Assert.Equal("", source.DisplayLabel);
            // 空骨架仍带 GH lane 的默认 using —— 空的是代码,不是 using。
            Assert.Contains("using Grasshopper;", source.GetUsingsCode());
            Assert.Contains("using Rhino.Geometry;", source.GetUsingsCode());
        }

        [Fact]
        public void HandoffFailedPlanIsBlankToo()
        {
            // 读不出来时**不拿示例冒充**:内容与空骨架一致,失败原因由 plan 携带给编辑器去说。
            GhEditorStartupPlan plan = GhEditorStartupPlan.HandoffFailed("handoff", "file is gone");
            ScriptSource source = Build(plan);

            Assert.True(source.IsEmpty);
            Assert.Equal("file is gone", plan.Error);
            Assert.Equal("handoff", plan.HandoffPath);
        }

        [Fact]
        public void ExamplePlanProducesCode()
        {
            ScriptSource source = Build(GhEditorStartupPlan.Example());

            Assert.False(source.IsEmpty_Main);
        }

        [Fact]
        public void LegacyEmptyScriptOverloadStillProducesBlank()
        {
            // 其余 10 个调用点都走这条旧重载且传 emptyScript: true,行为必须逐字不变。
            ScriptSource source = new ScriptSource(ScriptComplileMode.RhinoScript, null, true, langInCN: false);

            Assert.True(source.IsEmpty);
            Assert.Equal(ScriptComplileMode.RhinoScript, source.ScriptsMode);
        }

        [Fact]
        public void LegacyOverloadWithoutHandoffPathStillGetsExample()
        {
            // 无宿主启动 / Rhino lane 的既有行为:示例代码。
            ScriptSource source = new ScriptSource(ScriptComplileMode.RhinoScript, null, false, langInCN: false);

            Assert.False(source.IsEmpty_Main);
        }

        [Fact]
        public void ReferenceFilesFromPlanAndCallerMerge()
        {
            GhScriptPackage package = new GhScriptPackage { ExternalReferences = new[] { "/tmp/from-package.dll" } };

            ScriptSource source = new ScriptSource(
                ScriptComplileMode.GrasshopperScript,
                new[] { "/tmp/from-caller.dll" },
                GhEditorStartupPlan.BatteryScript(package, "handoff"),
                langInCN: false);

            Assert.Contains("/tmp/from-caller.dll", source.ReferenceFiles);
            Assert.Contains("/tmp/from-package.dll", source.ReferenceFiles);
        }
    }
}
