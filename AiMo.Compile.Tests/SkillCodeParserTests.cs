// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Compile.CodeScripts.Analysis;
using AiMo.Compile.Mode;
using Microsoft.CodeAnalysis.CSharp;

namespace AiMo.Compile.Tests;

/// <summary>
/// 语法解析层的行为契约。类型迁进 Runtime 并公开后,这些断言直接调用 API ——
/// 从前它们靠 <c>Assembly.Load</c> + 反射拿 internal 类型,那既脆弱又读不出意图。
/// </summary>
public class SkillCodeParserTests
{
    const string RhinoSkillCode = """
using AiMoCore;

public class Script_Instance : CSharpScriptInstance
{
    public override ScriptReturnValue Main()
    {
        Print("E2E skill-run smoke test");
        return true;
    }
}
""";

    const string GhSkillCode = """
using AiMoCore;
using Rhino.Geometry;

public class Script_Instance : GHCSharpScriptInstance
{
    public override void SolveInstance()
    {
        GetItem("Start Point", out Point3d startPoint);
        SetItem<int>("Segment Count", 3);
        Result = true;
    }
}
""";

    const string GhConstNameCode = """
using AiMoCore;
using Rhino.Geometry;

public class Script_Instance : GHCSharpScriptInstance
{
    public override void SolveInstance()
    {
        const string StartPointParam = "Start Point";
        const string SegmentCountParam = "Segment Count";
        GetItem(StartPointParam, out Point3d startPoint);
        SetItem<int>(SegmentCountParam, 3);
        Result = true;
    }
}
""";

    const string GhDeferredVariableCode = """
using AiMoCore;
using Rhino.Geometry;
using System.Collections.Generic;

public class Script_Instance : GHCSharpScriptInstance
{
    public override void SolveInstance()
    {
        const string BasePointParam = "Base Point";
        const string GlassParam = "Glass";

        Point3d basePoint;
        List<Brep> glassList = new List<Brep>();

        bool hasBasePoint = GetItem(BasePointParam, out basePoint);
        if (hasBasePoint)
        {
            glassList.Add(Brep.CreateFromBox(new Box(Plane.WorldXY, new Interval(0, 1), new Interval(0, 1), new Interval(0, 1))));
        }

        SetList(GlassParam, glassList);
        Result = glassList.Count;
    }
}
""";

    static SyntaxConvertResult Convert(string code)
    {
        return SyntaxConverter.ConvertDocumentToAiMoScriptSource(CSharpSyntaxTree.ParseText(code).GetRoot(), langInCN: true);
    }

    /// <summary>
    /// 转换器自己会初始化 using 库。先前这条测试靠反射把 <c>Inited</c> 标记打回 false ——
    /// 那既要求产品代码留一个可写的静态标记,又会和并发测试互相污染。
    /// 索引改成 <c>Lazy</c> 之后「只初始化一次」由类型保证,测试只需断言结果与已初始化状态。
    /// </summary>
    [Fact]
    public void Converts_rhino_script_and_initializes_usingfix_library()
    {
        SyntaxConvertResult result = Convert(RhinoSkillCode);

        Assert.True(result.Result, result.PrintInformation);
        Assert.Equal(ScriptComplileMode.RhinoScript, result.CompileMode);
        Assert.True(UsingFixLibrary.Inited);
    }

    /// <summary>并发预热必须收敛到同一张表,且不得抛异常(先前是非 volatile 双检 + 可变字典)。</summary>
    [Fact]
    public async Task UsingFixLibrary_InitIsSingleFlightAndStable()
    {
        await Task.WhenAll(Enumerable.Range(0, 64).Select(_ => Task.Run(UsingFixLibrary.Init)));

        Assert.True(UsingFixLibrary.Inited);
        SyntaxConvertResult result = Convert(RhinoSkillCode);
        Assert.True(result.Result, result.PrintInformation);
    }

    [Fact]
    public void Converts_gh_script_and_collects_parameters()
    {
        SyntaxConvertResult result = Convert(GhSkillCode);

        Assert.True(result.Result, result.PrintInformation);
        Assert.Equal(ScriptComplileMode.GrasshopperScript, result.CompileMode);
        Assert.Equal(2, result.GH_ParameterInfo.Length);
    }

    [Fact]
    public void Accepts_const_string_param_names()
    {
        SyntaxConvertResult result = Convert(GhConstNameCode);

        Assert.True(result.Result, result.PrintInformation);
        Assert.Equal(new[] { "Start Point", "Segment Count" }, result.GH_ParameterInfo.Select(x => x.ParamName));
    }

    [Fact]
    public void Infers_types_from_predeclared_variables_and_setlist_values()
    {
        SyntaxConvertResult result = Convert(GhDeferredVariableCode);

        Assert.True(result.Result, result.PrintInformation);
        Assert.Equal(new[] { "Base Point", "Glass" }, result.GH_ParameterInfo.Select(x => x.ParamName));
        Assert.Equal(new[] { "Point3d", "Brep" }, result.GH_ParameterInfo.Select(x => x.TypeName));
    }

    [Fact]
    public void Parse_rejects_code_whose_compile_mode_does_not_match_the_target()
    {
        // 语法层就拒绝「拿 Rhino 命令脚本去跑 GH 组件」—— 这一步发生在接触任何管道之前。
        Assert.Throws<InvalidDataException>(() =>
            Scripts.SkillCodeParser.Parse(RhinoSkillCode, ScriptComplileMode.GrasshopperScript, "", "", "", true));
    }

    [Fact]
    public void Parse_rejects_empty_code()
    {
        Assert.Throws<InvalidDataException>(() =>
            Scripts.SkillCodeParser.Parse("   ", ScriptComplileMode.RhinoScript, "", "", "", true));
    }
}
