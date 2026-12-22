// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Naming;
using Xunit;

namespace AiMo.Compile.Tests;

public class ComponentDisplayLabelHelperTests
{
    [Fact]
    public void GetShortInstanceId_returns_two_uppercase_hex_characters()
    {
        Guid instanceGuid = Guid.Parse("a7b8c9d0-1111-2222-3333-444455556666");

        string result = ComponentDisplayLabelHelper.GetShortInstanceId(instanceGuid);

        Assert.Equal("A7", result);
    }

    [Fact]
    public void NormalizeDisplayLabel_falls_back_for_generic_skill_description()
    {
        string result = ComponentDisplayLabelHelper.NormalizeDisplayLabel("Grasshopper skill run", "AiMoGH");

        Assert.Equal("AiMoGH", result);
    }

    [Fact]
    public void NormalizeDisplayLabel_collapses_multiline_text()
    {
        string result = ComponentDisplayLabelHelper.NormalizeDisplayLabel("Box from size\r\nwith default fallback", "AiMoGH");

        Assert.Equal("Box from size with default fallback", result);
    }
}
