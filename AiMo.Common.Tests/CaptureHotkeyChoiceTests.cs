// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Capture;

namespace AiMo.Common.Tests;

public class CaptureHotkeyChoiceTests
{
    [Theory]
    [InlineData("Ctrl+Win+A", "Ctrl+Win+A", 10, 0x41)]
    [InlineData(" win + alt + ctrl + s ", "Ctrl+Alt+Win+S", 11, 0x53)]
    [InlineData("Ctrl+Shift+F12", "Ctrl+Shift+F12", 6, 0x7b)]
    [InlineData("F13", "F13", 0, 0x7c)]
    [InlineData("f24", "F24", 0, 0x87)]
    [InlineData("Alt+0", "Alt+0", 1, 0x30)]
    [InlineData("Shift+F1", "Shift+F1", 4, 0x70)]
    public void ParsesAndNormalizes(string input, string canonical, int modifiers, int key)
    {
        Assert.True(CaptureHotkeyChoice.TryParse(input, out var choice, out var error), error);
        Assert.Equal(CaptureHotkeyAction.Bind, choice!.Action);
        Assert.Equal(canonical, choice.Combination);
        Assert.Equal((uint)modifiers, choice.Modifiers);
        Assert.Equal((uint)key, choice.Key);
    }

    [Theory]
    [InlineData(null)] [InlineData("")] [InlineData("A")] [InlineData("9")] [InlineData("F12")]
    [InlineData("Ctrl+")] [InlineData("Ctrl++A")] [InlineData("Ctrl+Ctrl+A")]
    [InlineData("A+Ctrl")] [InlineData("Ctrl+F25")] [InlineData("Ctrl+F0")]
    [InlineData("Ctrl+F01")] [InlineData("Ctrl+F+1")] [InlineData("Ctrl+F-1")]
    [InlineData("Ctrl+F１２")] [InlineData("Ctrl+Ä")] [InlineData("Meta+A")]
    [InlineData("Win+L")] [InlineData("Ctrl+Win+L")] [InlineData("Ctrl+Alt+Del")]
    [InlineData("Ctrl+Alt+Delete")] [InlineData("Alt+F4")] [InlineData("Ctrl+Alt+F4")]
    [InlineData("Ctrl+Shift+Esc")] [InlineData("Win+Shift+S")] [InlineData("Ctrl+Win+Shift+S")]
    [InlineData("PrtSc")] [InlineData("Alt+PrtSc")] [InlineData("Win+PrintScreen")]
    [InlineData("Ctrl+Shift+Snapshot")] [InlineData("Ctrl+On")]
    public void RejectsMalformedUnmodifiedAndSystemBindings(string? input)
    {
        Assert.False(CaptureHotkeyChoice.TryParse(input, out var choice, out var error));
        Assert.Null(choice);
        Assert.StartsWith("hotkey_", error);
    }

    [Fact]
    public void AllAllowedKeysRoundTrip()
    {
        var keys = Enumerable.Range('A', 26).Concat(Enumerable.Range('0', 10)).Select(n => ((char)n).ToString())
            .Concat(Enumerable.Range(1, 24).Select(n => $"F{n}"));
        foreach (string key in keys)
        {
            Assert.True(CaptureHotkeyChoice.TryParse("Ctrl+" + key, out var choice, out _));
            Assert.True(CaptureHotkeyChoice.TryParse(choice!.Combination, out var again, out _));
            Assert.Equal(choice.Key, again!.Key);
        }
    }

    [Theory]
    [InlineData("ON", CaptureHotkeyAction.On)] [InlineData(" off ", CaptureHotkeyAction.Off)]
    public void SwitchesAreActionsNotBindings(string input, CaptureHotkeyAction expected)
    {
        Assert.True(CaptureHotkeyChoice.TryParse(input, out var choice, out _));
        Assert.Equal(expected, choice!.Action);
        Assert.Empty(choice.FallbacksAfter(1409));
    }

    [Fact]
    public void OccupiedBindingWalksTheFallbackChainInOrder()
    {
        Assert.True(CaptureHotkeyChoice.TryParse(CaptureHotkeyChoice.DefaultCombination, out var primary, out _));
        Assert.Equal("Ctrl+Shift+C", primary!.Combination);
        Assert.Equal(6u, primary.Modifiers);
        Assert.Equal(0x43u, primary.Key);
        Assert.Equal(new[] { "Ctrl+Win+A", "Ctrl+Shift+Win+A" }, primary.FallbacksAfter(1409));
        Assert.Empty(primary.FallbacksAfter(5));
        Assert.Empty(primary.FallbacksAfter(0));
        Assert.True(CaptureHotkeyChoice.TryParse("Alt+Z", out var custom, out _));
        Assert.Equal(CaptureHotkeyChoice.FallbackCombinations, custom!.FallbacksAfter(1409));
        Assert.True(CaptureHotkeyChoice.TryParse("Ctrl+Win+A", out var second, out _));
        Assert.Equal(new[] { "Ctrl+Shift+Win+A" }, second!.FallbacksAfter(1409));
        Assert.True(CaptureHotkeyChoice.TryParse("Ctrl+Shift+Win+A", out var last, out _));
        Assert.Empty(last!.FallbacksAfter(1409));
        Assert.Equal(14u, last.Modifiers);
        Assert.Equal(0x41u, last.Key);
    }
}
