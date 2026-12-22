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
