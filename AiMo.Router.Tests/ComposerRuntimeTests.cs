// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using AiMo.Router.Core.Composer;
using Newtonsoft.Json.Linq;

namespace AiMo.Router.Tests;

/// <summary>
/// composer 迁到 router 核心之后的行为(task 4.7)。
///
/// 关键差别只有一条:每一步都经**注入的那条执行路径**跑,而不是自己 new 一个应用服务。
/// 自建服务意味着 composer 有自己的编译器、自己的缓存、自己的产物归属 ——
/// 于是 router 的回收器看不见 composer 的产物,而同一份 spec 经 CLI 与经 router 会走两条代码。
/// </summary>
public class ComposerRuntimeTests
{
    const string MinimalSpec = """
{
  "displayLabel": "Box From Size",
  "summary": "Make a box from three lengths.",
  "inputs": [ { "name": "Width", "type": "double", "access": "Item" } ],
  "outputs": [ { "name": "Box", "type": "Brep" } ],
  "body": [ "Result = 1;" ]
}
""";

    const string WiredSpec = """
{
  "displayLabel": "Wired",
  "summary": "Has one declared wire.",
  "inputs": [ { "name": "Width", "type": "double", "access": "Item" } ],
  "outputs": [ { "name": "Box", "type": "Brep" } ],
  "body": [ "Result = 1;" ],
  "wires": [
    { "sourceInstanceId": "self", "sourceOutput": "Box",
      "targetInstanceId": "00000000-0000-0000-0000-0000000000ff", "targetInput": "Geometry" }
  ]
}
""";

    static readonly SkillRunTargetInfo LockedTarget = new()
    {
        DocumentId = Guid.Parse("aaaaaaaa-0000-0000-0000-000000000001"),
        InstanceId = Guid.Parse("bbbbbbbb-0000-0000-0000-000000000002"),
        TargetGeneration = 3,
    };

    static ComposerCommand Command(ComposerAction action, string spec) => new()
    {
        RunId = Guid.NewGuid(),
        Action = action,
        // 非空身份是必需的:composer 每一步都建一次会话,而 router 在建会话前就拒绝空 AgentId。
        // 夹具不填的话这套测试会恒绿,而真实的 ComponentApply 每一步都被判 InvalidRequest。
        AgentId = "composer-tests-agent",
        Spec = JObject.Parse(spec),
        Target = new SkillRunTargetSelector { Kind = TargetKind.Grasshopper },
        DeadlineUtc = DateTimeOffset.UtcNow.AddMinutes(2),
    };

    static ExecutionReport Ok(SkillRunRequest request, SkillRunTargetInfo? target = null)
    {
        ExecutionReport report = ExecutionReport.Succeeded(request.RunId);
        report.TargetInfo = target ?? LockedTarget;
        return report;
    }

    [Fact]
    public async Task Scaffold_IsPurelyOffline()
    {
        int steps = 0;
        var runtime = new ComposerRuntime((request, _) => { steps++; return Task.FromResult(Ok(request)); });

        ComposerResult result = await runtime.RunAsync(
            Command(ComposerAction.ComponentScaffold, MinimalSpec), CancellationToken.None);

        Assert.True(result.Ok);
        Assert.Equal(0, steps);
        Assert.Equal("Box From Size", result.DisplayLabel);
        Assert.Contains("Script_Instance", result.Code);
        Assert.Equal("", result.OutputPath);
    }

    /// <summary>
    /// 装脚本 → 接线 → 还原脚本。第三步不是可选的:连线脚本是一次性的,
    /// 不装回去就等于把用户的组件永久留在"连线脚本"状态。
    /// </summary>
    [Fact]
    public async Task ApplyWithWires_RestoresTheComponentScript()
    {
        var codes = new List<string>();
        var runtime = new ComposerRuntime((request, _) =>
        {
            codes.Add(request.FullCode);
            return Task.FromResult(Ok(request));
        });

        ComposerResult result = await runtime.RunAsync(
            Command(ComposerAction.ComponentApply, WiredSpec), CancellationToken.None);

        Assert.True(result.Ok);
        Assert.Equal(3, codes.Count);
        Assert.Contains("WireDefinition", codes[1]);
        Assert.Equal(codes[0], codes[2]);
        Assert.NotNull(result.WireApplyReport);
    }

    /// <summary>接线失败也必须把组件脚本装回去 —— 一次失败不该让用户的组件永久留着连线代码。</summary>
    [Fact]
    public async Task ApplyWithWires_RestoresEvenWhenWiringFails()
    {
        var codes = new List<string>();
        var runtime = new ComposerRuntime((request, _) =>
        {
            codes.Add(request.FullCode);
            if (request.FullCode.Contains("WireDefinition", StringComparison.Ordinal))
            {
                return Task.FromResult(ExecutionReport.Fault(
                    request.RunId, ExecutionStatus.Failed, SkillErrorCodes.RuntimeFailed, "wire failed"));
            }
            return Task.FromResult(Ok(request));
        });

        ComposerResult result = await runtime.RunAsync(
            Command(ComposerAction.ComponentApply, WiredSpec), CancellationToken.None);

        Assert.False(result.Ok);
        Assert.Equal(SkillErrorCodes.RuntimeFailed, result.ErrorCode);
        Assert.Equal(3, codes.Count);
        Assert.Equal(codes[0], codes[2]);
    }

    /// <summary>目标锁定之后不再用调用方给的选择条件:多步 apply 必须打在同一个组件上。</summary>
    [Fact]
    public async Task Apply_LocksOntoTheFirstResolvedTarget()
    {
        var targets = new List<SkillRunTargetSelector>();
        var runtime = new ComposerRuntime((request, _) =>
        {
            targets.Add(request.Target);
            return Task.FromResult(Ok(request));
        });

        await runtime.RunAsync(Command(ComposerAction.ComponentApply, WiredSpec), CancellationToken.None);

        Assert.Equal(Guid.Empty, targets[0].InstanceId);
        Assert.All(targets.Skip(1), target =>
        {
            Assert.Equal(LockedTarget.InstanceId, target.InstanceId);
            Assert.Equal(LockedTarget.DocumentId, target.DocumentId);
        });
    }

    /// <summary>中途换了组件 = 把两份代码写到两个地方。必须中止,而且要以 TargetChanged 说清楚。</summary>
    [Fact]
    public async Task Apply_AbortsWhenTheTargetDrifts()
    {
        int step = 0;
        var runtime = new ComposerRuntime((request, _) =>
        {
            SkillRunTargetInfo target = step++ == 0
                ? LockedTarget
                : new SkillRunTargetInfo { DocumentId = Guid.NewGuid(), InstanceId = Guid.NewGuid() };
            return Task.FromResult(Ok(request, target));
        });

        ComposerResult result = await runtime.RunAsync(
            Command(ComposerAction.ComponentApply, WiredSpec), CancellationToken.None);

        Assert.False(result.Ok);
        Assert.Equal(SkillErrorCodes.TargetChanged, result.ErrorCode);
    }

    /// <summary>报告不带目标元数据就没法锁定 —— 那是 TargetInfoMissing,不是一个通用失败。</summary>
    [Fact]
    public async Task Apply_WithoutTargetMetadata_IsTargetInfoMissing()
    {
        var runtime = new ComposerRuntime((request, _) => Task.FromResult(ExecutionReport.Succeeded(request.RunId)));

        ComposerResult result = await runtime.RunAsync(
            Command(ComposerAction.ComponentApply, MinimalSpec), CancellationToken.None);

        Assert.False(result.Ok);
        Assert.Equal(SkillErrorCodes.TargetInfoMissing, result.ErrorCode);
    }

    /// <summary>apply 会把脚本推到真实组件上,空 body 等于把用户的脚本清空。</summary>
    [Fact]
    public async Task Apply_RefusesAnEmptyBody()
    {
        const string emptyBody = """
{
  "displayLabel": "Empty",
  "summary": "No statements.",
  "inputs": [],
  "outputs": [],
  "body": []
}
""";
        var runtime = new ComposerRuntime((request, _) => Task.FromResult(Ok(request)));

        ComposerResult result = await runtime.RunAsync(
            Command(ComposerAction.ComponentApply, emptyBody), CancellationToken.None);

        Assert.False(result.Ok);
        Assert.Equal(SkillErrorCodes.InvalidRequest, result.ErrorCode);
    }

    /// <summary>composer 的每一步用的语言必须来自命令,而不是进程全局标志。</summary>
    [Fact]
    public async Task Steps_CarryTheCommandLanguage()
    {
        var languages = new List<bool>();
        var runtime = new ComposerRuntime((request, _) =>
        {
            languages.Add(request.LangInCN);
            return Task.FromResult(Ok(request));
        });

        ComposerCommand command = Command(ComposerAction.ComponentApply, MinimalSpec);
        command.LangInCN = false;
        await runtime.RunAsync(command, CancellationToken.None);

        Assert.All(languages, language => Assert.False(language));
    }

    [Fact]
    public async Task Scaffold_WritesTheFileWhenAskedTo()
    {
        string path = Path.Combine(Path.GetTempPath(), $"aimo-composer-{Guid.NewGuid():N}", "Component.cs");
        var runtime = new ComposerRuntime((request, _) => Task.FromResult(Ok(request)));

        ComposerCommand command = Command(ComposerAction.ComponentScaffold, MinimalSpec);
        command.OutputPath = path;

        try
        {
            ComposerResult result = await runtime.RunAsync(command, CancellationToken.None);

            Assert.True(result.Ok);
            Assert.Equal(Path.GetFullPath(path), result.OutputPath);
            Assert.Contains("Script_Instance", File.ReadAllText(path));
            // 落盘了就不再回带一份代码 —— 否则调用方拿到两份同样的东西。
            Assert.Equal("", result.Code);
        }
        finally
        {
            Directory.Delete(Path.GetDirectoryName(path)!, recursive: true);
        }
    }
}
