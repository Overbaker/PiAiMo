// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using Xunit;

namespace AiMo.Common.Tests;

public class GrasshopperTargetSelectorTests
{
    static GrasshopperDocumentCandidate CreateDocument(string id, string name, bool isActive = false)
    {
        return new GrasshopperDocumentCandidate
        {
            DocumentId = Guid.Parse(id),
            DocumentName = name,
            IsActive = isActive,
        };
    }

    static GrasshopperControllerCandidate CreateController(
        string documentId,
        string instanceId,
        string displayTag,
        long registrationOrder)
    {
        return new GrasshopperControllerCandidate
        {
            DocumentId = Guid.Parse(documentId),
            InstanceId = Guid.Parse(instanceId),
            DisplayTag = displayTag,
            RegistrationOrder = registrationOrder,
        };
    }

    /// <summary>
    /// 缺陷 11.13:开着多块画布且请求不指名时,**fail-closed**,不拿"唯一活动画布"消歧。
    ///
    /// 这条测试原本叫 `Resolve_prefers_active_document_when_request_does_not_explicitly_target_one`,
    /// 断言的正是那个缺陷本身 —— 它让 code lane 猜一块画布并报成功,
    /// 而 operation lane 对同一个写法 ≠1 即拒。两条 lane 给相反的答案,调用方无从预料落在哪。
    /// 真机实测(2026-07-28,画布 2 块):code lane `Succeeded`、operation lane `TargetDocumentNotFound`。
    /// </summary>
    [Fact]
    public void Resolve_refuses_to_guess_when_several_documents_are_open_and_none_is_named()
    {
        GrasshopperTargetSelection result = GrasshopperTargetSelector.Resolve(
            new[]
            {
                CreateDocument("11111111-1111-1111-1111-111111111111", "Doc A"),
                CreateDocument("22222222-2222-2222-2222-222222222222", "Doc B", isActive: true),
            },
            new[]
            {
                CreateController(
                    "11111111-1111-1111-1111-111111111111",
                    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1",
                    "[AA] Work A",
                    registrationOrder: 1),
                CreateController(
                    "22222222-2222-2222-2222-222222222222",
                    "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb2",
                    "[BB] Work B",
                    registrationOrder: 2),
            },
            targetInstanceId: "",
            targetDocumentId: "",
            targetDocumentName: "");

        // 活动画布是 Doc B,旧实现会选它并报 Ready。现在两块都在候选里,一块都不猜。
        Assert.Equal(ControlPipeProtocol.StatusMultipleAiMoGHRegistered, result.StatusCode);
        Assert.Equal(Guid.Empty, result.SelectedDocumentId);
        Assert.Equal(Guid.Empty, result.SelectedInstanceId);
        // 拒绝理由要列出候选,否则调用方不知道该指名哪一个。
        Assert.Contains("Doc A", result.Detail);
        Assert.Contains("Doc B", result.Detail);
    }

    [Fact]
    public void Resolve_uses_exact_document_name_when_provided()
    {
        GrasshopperTargetSelection result = GrasshopperTargetSelector.Resolve(
            new[]
            {
                CreateDocument("11111111-1111-1111-1111-111111111111", "Lobby"),
                CreateDocument("22222222-2222-2222-2222-222222222222", "Facade", isActive: true),
            },
            new[]
            {
                CreateController(
                    "11111111-1111-1111-1111-111111111111",
                    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1",
                    "[AA] Lobby Work",
                    registrationOrder: 1),
                CreateController(
                    "22222222-2222-2222-2222-222222222222",
                    "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb2",
                    "[BB] Facade Work",
                    registrationOrder: 2),
            },
            targetInstanceId: "",
            targetDocumentId: "",
            targetDocumentName: "Lobby");

        Assert.Equal(ControlPipeProtocol.StatusReady, result.StatusCode);
        Assert.Equal(Guid.Parse("11111111-1111-1111-1111-111111111111"), result.SelectedDocumentId);
        Assert.Equal(Guid.Parse("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1"), result.SelectedInstanceId);
    }

    /// <summary>
    /// 「需要写代码时才放电池」：画布上零 AiMoGH 时，选择器回 Ready + CreateWorkController，由会话按需建一个。
    /// 这条测试原本叫 `…when_document_only_has_system_battery`，断言的是「只剩自动插入的状态电池时另建工作组件」——
    /// 状态电池 2026-09-03 退役后，那个前置状态不再可达，场景收敛为「零组件」。
    /// </summary>
    [Fact]
    public void Resolve_requests_work_controller_creation_when_document_has_no_component()
    {
        GrasshopperTargetSelection result = GrasshopperTargetSelector.Resolve(
            new[]
            {
                CreateDocument("11111111-1111-1111-1111-111111111111", "Facade", isActive: true),
            },
            Array.Empty<GrasshopperControllerCandidate>(),
            targetInstanceId: "",
            targetDocumentId: "",
            targetDocumentName: "");

        Assert.Equal(ControlPipeProtocol.StatusReady, result.StatusCode);
        Assert.Equal(Guid.Parse("11111111-1111-1111-1111-111111111111"), result.SelectedDocumentId);
        Assert.Equal(Guid.Empty, result.SelectedInstanceId);
        Assert.True(result.CreateWorkController);
    }

    /// <summary>画布上恰好一个 AiMoGH（不论谁放的、有没有端口）就用它，不再另建。</summary>
    [Fact]
    public void Resolve_reuses_the_single_component_regardless_of_its_ports()
    {
        GrasshopperTargetSelection result = GrasshopperTargetSelector.Resolve(
            new[]
            {
                CreateDocument("11111111-1111-1111-1111-111111111111", "Facade", isActive: true),
            },
            new[]
            {
                CreateController(
                    "11111111-1111-1111-1111-111111111111",
                    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1",
                    "[AA] AiMoGH",
                    registrationOrder: 1),
            },
            targetInstanceId: "",
            targetDocumentId: "",
            targetDocumentName: "");

        Assert.Equal(ControlPipeProtocol.StatusReady, result.StatusCode);
        Assert.Equal(Guid.Parse("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1"), result.SelectedInstanceId);
        Assert.False(result.CreateWorkController);
    }

    [Fact]
    public void Resolve_requires_explicit_instance_when_document_has_multiple_work_controllers()
    {
        GrasshopperTargetSelection result = GrasshopperTargetSelector.Resolve(
            new[]
            {
                CreateDocument("11111111-1111-1111-1111-111111111111", "Facade", isActive: true),
            },
            new[]
            {
                CreateController(
                    "11111111-1111-1111-1111-111111111111",
                    "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1",
                    "[AA] Work A",
                    registrationOrder: 1),
                CreateController(
                    "11111111-1111-1111-1111-111111111111",
                    "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb2",
                    "[BB] Work B",
                    registrationOrder: 2),
            },
            targetInstanceId: "",
            targetDocumentId: "",
            targetDocumentName: "");

        Assert.Equal(ControlPipeProtocol.StatusMultipleAiMoGHRegisteredInDocument, result.StatusCode);
        Assert.Contains("Work A", result.Detail);
        Assert.Contains("Work B", result.Detail);
    }

    [Fact]
    public void Resolve_fails_when_document_name_is_ambiguous()
    {
        GrasshopperTargetSelection result = GrasshopperTargetSelector.Resolve(
            new[]
            {
                CreateDocument("11111111-1111-1111-1111-111111111111", "Facade"),
                CreateDocument("22222222-2222-2222-2222-222222222222", "Facade", isActive: true),
            },
            Array.Empty<GrasshopperControllerCandidate>(),
            targetInstanceId: "",
            targetDocumentId: "",
            targetDocumentName: "Facade");

        Assert.Equal(ControlPipeProtocol.StatusAmbiguousTargetDocumentName, result.StatusCode);
        Assert.Contains("Facade", result.Detail);
    }
}
