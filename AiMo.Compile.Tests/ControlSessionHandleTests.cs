// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Session;
using AiMo.Compile.Connect;

namespace AiMo.Compile.Tests;

public class ControlSessionHandleTests
{
    [Fact]
    public void Handle_CarriesTypedControlSessionId()
    {
        var sessionId = new ControlSessionId("session-123");

        var handle = new ControlSessionHandle("session-pipe", sessionId, null);

        Assert.Equal(sessionId, handle.ControlSessionId);
    }
}
