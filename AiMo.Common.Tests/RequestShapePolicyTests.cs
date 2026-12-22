// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using Xunit;

namespace AiMo.Common.Tests;

/// <summary>
/// `RequestShapePolicy` 是纯逻辑、单一来源:Router 与两个插件共用同一套请求形状规则。
/// 在这里测,规则就只需要证明一次;放到 Router 里测则只证明了 Router 那一条调用路径。
/// </summary>
public class RequestShapePolicyTests
{
    /// <summary>
    /// 缺陷 11.4 的纯核面:没有 agent 身份的会话绑不了,它的 handle 也永远 resume 不了,
    /// 所以身份缺失必须在**建会话之前**判死,而不是留给宿主"跳过写绑定"。
    /// </summary>
    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData(" ")]
    [InlineData("\t\n")]
    public void AnAbsentAgentId_IsRefused(string? agentId)
    {
        Assert.False(RequestShapePolicy.HasSessionIdentity(agentId!, out string reason));
        Assert.NotEmpty(reason);
    }

    /// <summary>
    /// 只要求非空,**不**对格式做任何断言:身份是外部编排者铸的,
    /// 这一层去猜它该长什么样,只会把合法调用方挡在外面。
    /// </summary>
    [Theory]
    [InlineData("a")]
    [InlineData("claude-code")]
    [InlineData("agent/with:punctuation-42")]
    [InlineData("  padded-but-not-empty  ")]
    public void AnyNonBlankAgentId_IsAccepted(string agentId)
    {
        Assert.True(RequestShapePolicy.HasSessionIdentity(agentId, out string reason));
        Assert.Empty(reason);
    }

    /// <summary>拒绝理由要能让调用方自己改对请求,所以必须点名是哪个字段。</summary>
    [Fact]
    public void TheRefusalNamesTheOffendingField()
    {
        RequestShapePolicy.HasSessionIdentity("", out string reason);
        Assert.Contains("AgentId", reason);
    }

    /// <summary>
    /// 缺陷 11.2:Rhino 请求里的 `DocumentId` / `InstanceId` 会被 `SessionRequestFor` 静默丢弃。
    /// 调用方以为自己指定了目标,而执行落在别处 —— 必须判死而不是丢掉。
    /// </summary>
    [Theory]
    [InlineData(true, false, "DocumentId")]
    [InlineData(false, true, "InstanceId")]
    [InlineData(true, true, "DocumentId")]
    public void ARhinoRequest_CannotCarryGrasshopperSelectors(bool doc, bool instance, string named)
    {
        bool ok = RequestShapePolicy.SelectorMatchesKind(
            TargetKind.Rhino, doc ? Guid.NewGuid() : Guid.Empty, instance ? Guid.NewGuid() : Guid.Empty,
            out string reason);

        Assert.False(ok);
        Assert.Contains(named, reason);
    }

    [Fact]
    public void ARhinoRequestWithNoGrasshopperSelectors_IsAccepted()
    {
        Assert.True(RequestShapePolicy.SelectorMatchesKind(
            TargetKind.Rhino, Guid.Empty, Guid.Empty, out string reason));
        Assert.Empty(reason);
    }

    /// <summary>
    /// **这条规则是单向的,别把它写成对称的**:GH 请求带 `DocumentId` / `InstanceId` 是它们的本职,
    /// 而 GH 请求同时带 `RhinoDocumentId` 也是正常的 —— GH 会话回的 `TargetInfo`
    /// 本就同时带宿主 Rhino 文档与画布文档。写成对称会挡掉合法调用方。
    ///
    /// 穷举四种组合而不是只测一种:任何一格被加上限制都会让这条变红。
    /// (`RhinoDocumentId` 不进本方法的参数面 —— 它对两族都合法,没有可判的东西。)
    /// </summary>
    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public void AGrasshopperRequest_IsNeverConstrainedByThisRule(bool doc, bool instance)
    {
        Assert.True(RequestShapePolicy.SelectorMatchesKind(
            TargetKind.Grasshopper,
            doc ? Guid.NewGuid() : Guid.Empty,
            instance ? Guid.NewGuid() : Guid.Empty,
            out string reason));
        Assert.Empty(reason);
    }
}
