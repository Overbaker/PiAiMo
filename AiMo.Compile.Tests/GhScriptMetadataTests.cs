// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Grasshopper;
using AiMo.Compile.CodeScripts;
using AiMo.Compile.CodeScripts.Analysis;
using AiMo.Compile.Mode;
using AiMo.Compile.Scripts;
using Microsoft.CodeAnalysis.CSharp;

namespace AiMo.Compile.Tests;

public class GhScriptMetadataTests
{
    private static string Code(string body) => """
        using System.Collections.Generic;
        using Rhino.Geometry;
        using AiMoCore;
        public class Script_Instance : GHCSharpScriptInstance
        {
            public override void SolveInstance()
            {
        """ + body + "\n}\n}\npublic class Helper {}";

    private static SyntaxConvertResult Parse(string code)
    {
        var result = SyntaxConverter.ConvertDocumentToAiMoScriptSource(CSharpSyntaxTree.ParseText(code).GetRoot(), false);
        Assert.True(result.Result, result.PrintInformation);
        return result;
    }

    private static GhScriptPackage WritePackage(ScriptSource source)
    {
        string directory = Path.Combine(Path.GetTempPath(), "aimo-gh-metadata-" + Guid.NewGuid());
        Directory.CreateDirectory(directory);
        try
        {
            string dll = Path.Combine(directory, "script.dll");
            ((ICompilerScript)source).OnCompileSuccess(new CompiledResult(dll, ""));
            Assert.True(GhScriptPackageIO.TryRead(GhScriptPackageIO.GetSameScriptPath(dll), out var package));
            return package;
        }
        finally { Directory.Delete(directory, true); }
    }

    private static object[] Parameters(IEnumerable<GhParameterDescriptor> parameters) =>
        parameters.Select(p => (object)(p.Index, p.MethodName, p.ParamName, p.TypeName)).ToArray();

    [Theory]
    [InlineData(" ")]
    [InlineData("\n")]
    public void EditorSyncPublishesAllMeshOutputsLikeTheRouter(string separator)
    {
        string code = Code(string.Join(separator, new[] {
            "var masses = new List<Mesh>(); var screens = new List<Mesh>(); var site = new List<Mesh>();",
            "SetList<Mesh>(\"Building masses\", masses);",
            "SetList<Mesh>(\"Facade lattice\", screens);",
            "SetList<Mesh>(\"Waterfront\", site);" }));
        var result = Parse(code);
        Assert.Equal(3, result.GH_ParameterInfo.Length);
        var editor = new ScriptSource(ScriptComplileMode.GrasshopperScript, null, true);
        editor.ApplySyntaxResult(result, out bool modeChanged);
        Assert.False(modeChanged);
        var package = WritePackage(editor);
        var router = SkillCodeParser.Parse(code, ScriptComplileMode.GrasshopperScript, "", "", "", false);
        Assert.Equal(Parameters(router.GH_ParamsInfos), Parameters(package.Parameters));
        Assert.Equal(new[] { "Building masses", "Facade lattice", "Waterfront" }, package.Parameters.Select(p => p.ParamName));
        Assert.All(package.Parameters, p => { Assert.Equal("SetList", p.MethodName); Assert.Contains("Mesh", p.TypeName); });
        Assert.True(package.HasPublicCustomizedClasses);
    }

    [Fact]
    public void ReopeningAndResavingPreservesPackageMetadata()
    {
        var package = new GhScriptPackage {
            Mains = new[] { "SetList<Mesh>(\"Building masses\", new List<Mesh>());" },
            Parameters = new[] { new GhParameterDescriptor(0, "SetList", "Building masses", "Rhino.Geometry.Mesh") },
            HasPublicCustomizedClasses = true, DisplayLabel = "Building" };
        var source = new ScriptSource(ScriptComplileMode.GrasshopperScript, null, GhEditorStartupPlan.BatteryScript(package, "fixture"));
        var saved = WritePackage(source);
        Assert.Equal(Parameters(package.Parameters), Parameters(saved.Parameters));
        Assert.True(saved.HasPublicCustomizedClasses);
        Assert.Equal(package.DisplayLabel, saved.DisplayLabel);
        Assert.Equal(package.Mains, saved.Mains);
    }

    [Fact]
    public void SyncReplacesRenamedOutputsAndClearsDeletedMetadata()
    {
        var source = new ScriptSource(ScriptComplileMode.GrasshopperScript, null, true);
        source.ApplySyntaxResult(Parse(Code("SetList<Mesh>(\"Old\", new List<Mesh>());")), out _);
        Assert.Equal("Old", Assert.Single(WritePackage(source).Parameters).ParamName);
        source.ApplySyntaxResult(Parse(Code("SetList<Mesh>(\"New\", new List<Mesh>());")), out _);
        Assert.Equal("New", Assert.Single(WritePackage(source).Parameters).ParamName);
        source.ApplySyntaxResult(Parse(Code("").Replace("public class Helper {}", "")), out _);
        Assert.Empty(WritePackage(source).Parameters);
        Assert.False(source.HasPublicCustomizedClasses);
    }

    [Fact]
    public void SyncPreservesInputDescriptorsAndReportsModeChanges()
    {
        var source = new ScriptSource(ScriptComplileMode.RhinoScript, null, true);
        var result = Parse(Code("GetItem<double>(\"Height\", out double height); SetItem<double>(\"Result\", height);"));
        source.ApplySyntaxResult(result, out bool changed);
        Assert.True(changed);
        Assert.Equal(ScriptComplileMode.GrasshopperScript, source.ScriptsMode);
        Assert.Equal(Parameters(result.GH_ParameterInfo), Parameters(WritePackage(source).Parameters));
        Assert.Equal(new[] { "GetItem", "SetItem" }, source.GH_ParamsInfos.Select(p => p.MethodName));
    }

    [Fact]
    public void FailedParseCannotReplaceCurrentSource()
    {
        var source = new ScriptSource(ScriptComplileMode.GrasshopperScript, null, true);
        source.MainCode.UpdateLines(new[] { "// Keep this script" });
        Assert.Throws<ArgumentException>(() => source.ApplySyntaxResult(new SyntaxConvertResult(), out _));
        Assert.Equal(new[] { "// Keep this script" }, source.MainCode.Lines);
    }
}
