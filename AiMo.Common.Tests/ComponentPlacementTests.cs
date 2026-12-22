// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Canvas;
using Xunit;

namespace AiMo.Common.Tests;

public class ComponentPlacementTests
{
    [Fact]
    public void EmptyCanvas_UsesDefaultSlot()
    {
        (float x, float y) = ComponentPlacement.NextFreeSlot(System.Array.Empty<(float, float, float, float)>());
        Assert.Equal(ComponentPlacement.DefaultX, x);
        Assert.Equal(ComponentPlacement.DefaultY, y);
    }

    [Fact]
    public void NullInput_BehavesLikeEmptyCanvas()
    {
        (float x, float y) = ComponentPlacement.NextFreeSlot(null!);
        Assert.Equal((ComponentPlacement.DefaultX, ComponentPlacement.DefaultY), (x, y));
    }

    [Fact]
    public void PlacesRightOfEverything_AlignedToTopmost()
    {
        var bounds = new[]
        {
            (Left: 0f, Top: 50f, Right: 100f, Bottom: 90f),
            (Left: 30f, Top: 10f, Right: 300f, Bottom: 40f),   // 最靠右、最靠上
            (Left: -20f, Top: 200f, Right: 60f, Bottom: 260f),
        };
        (float x, float y) = ComponentPlacement.NextFreeSlot(bounds);
        Assert.Equal(300f + ComponentPlacement.Gap, x);
        Assert.Equal(10f, y);
    }

    [Fact]
    public void NeverOverlapsAnExistingBox()
    {
        var bounds = new[] { (Left: 0f, Top: 0f, Right: 200f, Bottom: 200f), (Left: 100f, Top: 100f, Right: 400f, Bottom: 150f) };
        (float x, float _) = ComponentPlacement.NextFreeSlot(bounds);
        foreach ((float _, float _, float right, float _) in bounds)
        {
            Assert.True(x > right);
        }
    }
}
