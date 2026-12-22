// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Reflection;
using AiMo.Common.Router;
using AiMo.Router.Core;
using AiMo.Router.Core.Abstractions;
using AiMo.Router.Dispatch;
using AiMo.Router.NamedPipes;
using AiMo.Router.Tests.Support;

namespace AiMo.Router.Tests;

public class HostProcessDiscoveryTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void EnumerationFailureIsNeverAnEmptyHostList(bool denied)
    {
        var method = typeof(NamedPipeHostDiscovery).GetMethod("EnumeratePipes", BindingFlags.NonPublic | BindingFlags.Static)!;
        Func<string, string[]> reader = _ => throw (denied ? new UnauthorizedAccessException("denied") : new IOException("unavailable"));
        var error = Assert.Throws<TargetInvocationException>(() => method.Invoke(null, new object[] { reader }));
        Assert.IsAssignableFrom<Exception>(error.InnerException);
        Assert.Equal(denied ? typeof(UnauthorizedAccessException) : typeof(IOException), error.InnerException!.GetType());
    }

    [Fact]
    public async Task RouterAdvertisesAuthoritativeDiscoveryAndReportsFailureExplicitly()
    {
        using var router = new RouterExecutionService(new FakeHostTransport(), new FakeScriptCompiler(), timeouts: TestTimeouts.Fast);
        router.Lifecycle.TryBeginListening();
        var dispatcher = new RouterRequestDispatcher(router, new UnavailableDiscovery());
        var status = await dispatcher.DispatchAsync(new RouterRequestFrame { V = RouterControlPipeProtocol.Version, RequestId = Guid.NewGuid(), Verb = RouterControlPipeProtocol.StatusVerb }, CancellationToken.None);
        Assert.Contains("AuthoritativeHostDiscovery", status.Router!.Features);
        var result = await dispatcher.DispatchAsync(new RouterRequestFrame { V = RouterControlPipeProtocol.Version, RequestId = Guid.NewGuid(), Verb = RouterControlPipeProtocol.ListInstancesVerb }, CancellationToken.None);
        Assert.Equal("HostDiscoveryUnavailable", result.Code);
        Assert.Null(result.Instances);
    }

    sealed class UnavailableDiscovery : IHostDiscovery
    {
        public Task<IReadOnlyList<HostInstanceDescriptor>> ListInstancesAsync(CancellationToken cancellationToken)
            => Task.FromException<IReadOnlyList<HostInstanceDescriptor>>(new IOException("unavailable"));
    }
}
