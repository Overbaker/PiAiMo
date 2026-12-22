// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Router;
using AiMo.Common.Session;
using Xunit;

namespace AiMo.Common.Tests;

/// <summary>sweep 11.19：从未解算过的文档不是忙。</summary>
public class GhSolverStateClassifierTests
{
    [Theory]
    [InlineData(GhProcessPhase.PostProcess, 0, HostDocumentSolverState.Idle)]
    [InlineData(GhProcessPhase.PostProcess, 3, HostDocumentSolverState.Idle)]
    [InlineData(GhProcessPhase.Aborted, 0, HostDocumentSolverState.Idle)]
    [InlineData(GhProcessPhase.PreProcess, 0, HostDocumentSolverState.NeverSolved)]
    [InlineData(GhProcessPhase.PreProcess, 1, HostDocumentSolverState.Solving)]
    [InlineData(GhProcessPhase.Process, 0, HostDocumentSolverState.Solving)]
    [InlineData(GhProcessPhase.Process, 2, HostDocumentSolverState.Solving)]
    public void Classify_MapsPhaseAndDepth(GhProcessPhase phase, int depth, string expected)
    {
        Assert.Equal(expected, GhSolverStateClassifier.Classify(phase, depth));
    }

    [Fact]
    public void NeverSolved_IsNotBusy_ButSolvingIs()
    {
        // 11.19 的反例：旧判据在这里返回 false，让首次代码 lane 执行白等 15 秒。
        Assert.True(GhSolverStateClassifier.CanMutateNow(HostDocumentSolverState.NeverSolved));
        Assert.True(GhSolverStateClassifier.CanMutateNow(HostDocumentSolverState.Idle));
        Assert.False(GhSolverStateClassifier.CanMutateNow(HostDocumentSolverState.Solving));
    }
}
