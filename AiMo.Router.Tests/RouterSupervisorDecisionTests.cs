// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Router;

namespace AiMo.Router.Tests
{
    public class RouterSupervisorDecisionTests
    {
        [Fact]
        public void ArbitraryObservationCombinationsAreTotalAndDeterministic()
        {
            foreach (int flags in Enumerable.Range(0, 64))
                foreach (string? state in new[] { null, "ready", "existing", "failed", "invalid" })
                {
                    RouterStartupRecord? record = state == null ? null : new(state,
                        (flags & 1) != 0 ? 20 : 21, 10, "pipe", state == "failed" ? "listener_failed" : null);
                    var input = new RouterSupervisorObservations(10, "pipe", 20,
                        (flags & 2) != 0 ? 0 : null, (flags & 4) != 0, (flags & 8) != 0,
                        (flags & 16) != 0, (flags & 32) != 0, null, record);
                    var actual = RouterSupervisorDecision.Decide(input);
                    Assert.Equal(actual, RouterSupervisorDecision.Decide(input));
                    if (actual.Phase == RouterSupervisorPhase.Ready)
                    {
                        Assert.True(record.HasValue);
                        Assert.True(RouterStartupProtocol.Matches(record.Value, 20, 10, "pipe"));
                        Assert.Null(input.ExitCode);
                        Assert.False(input.External);
                        Assert.False(input.Stopping);
                    }
                }
        }
    }
}
