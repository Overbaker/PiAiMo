// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using AiMo.Router.Core.Composer;
using Newtonsoft.Json.Linq;

namespace AiMo.Router.Tests;

/// <summary>
/// 块D 的本机可验证面:规格解析、脚本生成、快照解析、插件匹配。
/// (目标锁已上提为 Sequence 的公共件，它的用例随之搬到 SequenceTests。)
/// TargetInfo / ExecutionReport 直接复用 ControlContracts —— 无跨语言镜像,故无往返漂移可测。
/// </summary>
public class ComposerTests
{
    const string MinimalSpec = """
{
  "displayLabel": "Box From Size",
  "summary": "Make a box from three lengths.",
  "inputs": [
    { "name": "Width", "type": "double", "access": "Item" },
    { "name": "Depth", "type": "double", "access": "List" }
  ],
  "outputs": [ { "name": "Box", "type": "Brep" } ],
  "body": [ "Result = 1;" ]
}
""";

    static string WriteSpec(string json)
    {
        string path = Path.Combine(Path.GetTempPath(), $"aimo-spec-{Guid.NewGuid():N}.json");
        File.WriteAllText(path, json);
        return path;
    }

    static ComponentSpec Load(string json)
    {
        string path = WriteSpec(json);
        try
        {
            ComponentSpec.RejectDuplicateKeys(json);
            return ComponentSpec.Load(path);
        }
        finally
        {
            File.Delete(path);
        }
    }

    [Fact]
    public void Spec_roundtrips_through_canonical_field_names()
    {
        ComponentSpec spec = Load(MinimalSpec);

        Assert.Equal("Box From Size", spec.DisplayLabel);
        Assert.Equal(PortAccess.Item, spec.Inputs[0].Access);
        Assert.Equal(PortAccess.List, spec.Inputs[1].Access);
        Assert.Single(spec.Outputs);

        // 往返:序列化回 JSON 再读一遍,得到同一份规格。
        ComponentSpec again = Load(spec.ToJson().ToString());
        Assert.Equal(spec.ToJson().ToString(), again.ToJson().ToString());
    }

    [Theory]
    // 别名汤已去掉:label/name/title 这些从前被接受的写法现在是未知字段,必须报错而不是静默取默认值。
    [InlineData("""{ "label": "X", "summary": "s", "body": ["a"] }""")]
    [InlineData("""{ "displayLabel": "X", "description": "s", "body": ["a"] }""")]
    [InlineData("""{ "displayLabel": "X", "summary": "s", "bodyLines": ["a"] }""")]
    public void Spec_rejects_unknown_alias_fields(string json)
    {
        Assert.Throws<InvalidDataException>(() => Load(json));
    }

    [Fact]
    public void Spec_rejects_duplicate_keys()
    {
        Assert.Throws<InvalidDataException>(() => Load(
            """{ "displayLabel": "A", "displayLabel": "B", "summary": "s", "body": ["a"] }"""));
    }

    [Fact]
    public void Spec_rejects_duplicate_port_names()
    {
        Assert.Throws<InvalidDataException>(() => Load("""
{
  "displayLabel": "X", "summary": "s", "body": ["a"],
  "inputs": [ { "name": "A", "type": "double" } ],
  "outputs": [ { "name": "a", "type": "double" } ]
}
"""));
    }

    [Fact]
    public void Spec_apply_requires_a_body()
    {
        ComponentSpec spec = Load("""{ "displayLabel": "X", "summary": "s" }""");
        Assert.Throws<InvalidDataException>(spec.ValidateForApply);
    }

    [Fact]
    public void Script_generation_is_deterministic_and_binds_ports()
    {
        ComponentSpec spec = Load(MinimalSpec);

        string first = GhScriptGenerator.Component(spec);
        string second = GhScriptGenerator.Component(spec);

        Assert.Equal(first, second);
        Assert.Contains("const string WidthParam = \"Width\";", first);
        Assert.Contains("GetItem<double>(WidthParam, out double width);", first);
        Assert.Contains("GetList<double>(DepthParam, out double[] depth);", first);
        Assert.Contains("using AiMoCore;", first);
        // 行尾归一:模板 checkout 的行尾设置不得改变产物。
        Assert.DoesNotContain("\r", first);
    }

    [Fact]
    public void Wire_apply_script_embeds_declared_wires_in_order()
    {
        ComponentSpec spec = Load("""
{
  "displayLabel": "X", "summary": "s", "body": ["Result = 1;"],
  "wires": [
    { "sourceInstanceId": "self", "sourceOutput": "Box", "targetInstanceId": "11111111-1111-1111-1111-111111111111", "targetInput": "Geometry" },
    { "sourceInstanceId": "22222222-2222-2222-2222-222222222222", "sourceOutput": "N", "targetInstanceId": "self", "targetInput": "Width" }
  ]
}
""");
        string script = GhScriptGenerator.WireApply(spec);

        int first = script.IndexOf("\"Box\"", StringComparison.Ordinal);
        int second = script.IndexOf("\"N\"", StringComparison.Ordinal);
        Assert.True(first > 0 && second > first, "Wire literals must keep declaration order.");
        Assert.Equal(script, GhScriptGenerator.WireApply(spec));
    }

    [Fact]
    public void Generator_rejects_port_names_that_collide_as_identifiers()
    {
        // "foo-bar" 与 "foo bar" 都会塌成 FooBarParam:不挡住就生成一份编译不过的脚本,而 scaffold 报 ok。
        ComponentSpec spec = Load("""
{
  "displayLabel": "X", "summary": "s", "body": ["Result = 1;"],
  "inputs": [ { "name": "foo-bar", "type": "double" }, { "name": "foo bar", "type": "double" } ]
}
""");
        Assert.Throws<InvalidDataException>(() => GhScriptGenerator.Component(spec));
    }

    [Fact]
    public void Wire_apply_script_fails_the_run_when_a_wire_cannot_be_made()
    {
        ComponentSpec spec = Load("""
{
  "displayLabel": "X", "summary": "s", "body": ["Result = 1;"],
  "wires": [ { "sourceInstanceId": "self", "sourceOutput": "Box", "targetInstanceId": "11111111-1111-1111-1111-111111111111", "targetInput": "Geometry" } ]
}
""");
        string script = GhScriptGenerator.WireApply(spec);

        // 接不上必须抛,不能只 Print 一句然后返回 wire-apply-complete。
        Assert.Contains("failures.Add", script);
        Assert.Contains("throw new InvalidOperationException", script);
        int failureThrow = script.IndexOf("Wire apply failed", StringComparison.Ordinal);
        int complete = script.IndexOf("wire-apply-complete", StringComparison.Ordinal);
        Assert.True(failureThrow > 0 && failureThrow < complete, "The failure gate must precede the success result.");
    }

    [Fact]
    public void Wire_apply_requires_at_least_one_wire()
    {
        Assert.Throws<InvalidDataException>(() => GhScriptGenerator.WireApply(Load(MinimalSpec)));
    }
}
