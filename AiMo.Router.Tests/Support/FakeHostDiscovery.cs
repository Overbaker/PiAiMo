// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Router;
using AiMo.Common.Transport;
using AiMo.Router.Core.Abstractions;

namespace AiMo.Router.Tests.Support;

/// <summary>
/// 可编排的实例发现。默认空集 —— "没有宿主在跑"是一个完全正常的状态,
/// 而让测试默认拿到一个宿主会让"忘了指定实例"这类缺陷在测试里看不出来。
/// </summary>
public sealed class FakeHostDiscovery : IHostDiscovery
{
    readonly List<HostInstanceDescriptor> instances = new();

    public int ListCallCount { get; private set; }

    public FakeHostDiscovery Add(ControlTarget kind, Guid hostInstanceId, string state = HostInstanceState.Ready)
    {
        instances.Add(new HostInstanceDescriptor
        {
            HostInstanceId = hostInstanceId,
            HostInstanceShort = AiMo.Common.ShortId.Of(hostInstanceId),
            Kind = kind,
            State = state,
            ProductVersion = "8.0.test",
        });
        return this;
    }

    public Task<IReadOnlyList<HostInstanceDescriptor>> ListInstancesAsync(CancellationToken cancellationToken)
    {
        ListCallCount++;
        return Task.FromResult<IReadOnlyList<HostInstanceDescriptor>>(instances.ToList());
    }
}
