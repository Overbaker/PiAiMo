// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Common.Transport
{
    /// <summary>
    /// 一个**已解析到具体进程**的宿主控制端点。
    ///
    /// 它取代了先前到处传的裸 <see cref="ControlTarget"/>：只带 target 的调用点无法表达"哪一个 Rhino",
    /// 于是连接、取消、探活各自去拼那个按用户作用域的旧名，落到哪个进程由 Windows 决定。
    /// 把实例身份塞进同一个值里，是让"落错进程"在类型层面就说不出口。
    /// </summary>
    /// <remarks>
    /// 公开形状保持 positional record struct(<c>init</c> 属性 <see cref="Target"/> / <see cref="HostInstanceId"/>、
    /// 构造器参数名、<c>Deconstruct(out ControlTarget, out Guid)</c>)——这是它自首版起的公开契约
    /// (deferred-defect-sweep 11.1)。handle 恢复路径只有 8 位短身份,存在私有字段里,
    /// 且只在 <see cref="HostInstanceId"/> 为空时生效,因此 <c>with { HostInstanceId = … }</c> 不会留下陈旧短形式。
    /// 成员级形状由 <c>PublicApiBaselineTests.HostEndpointKeepsItsPositionalPublicShape</c> 锁定。
    /// </remarks>
    public readonly record struct HostEndpoint(ControlTarget Target, Guid HostInstanceId)
    {
        readonly string? _handleShort;

        HostEndpoint(ControlTarget target, string hostInstanceShort)
            : this(target, Guid.Empty)
        {
            if (!ShortId.IsValid(hostInstanceShort))
            {
                throw new ArgumentException("A handle endpoint requires 8 lowercase hex digits.", nameof(hostInstanceShort));
            }
            _handleShort = hostInstanceShort;
        }

        /// <summary>实际进入实例管道名的 8 位身份：有完整身份时由它派生；从 target handle 恢复时取 handle 携带的短形式。</summary>
        public string HostInstanceShort =>
            HostInstanceId != Guid.Empty ? ShortId.Of(HostInstanceId) : (_handleShort ?? "");

        public bool IsEmpty => string.IsNullOrEmpty(HostInstanceShort);

        public string PipeNameForCurrentUser() =>
            ControlPipeNames.ForInstanceShort(Target, Environment.UserName, HostInstanceShort);

        /// <summary>从自包含 handle 定位实例；不需要、也不可能从 8 位前缀还原完整 Guid。</summary>
        public static HostEndpoint FromShort(ControlTarget target, string hostInstanceShort) =>
            new HostEndpoint(target, hostInstanceShort);

        /// <summary>本进程自己的端点。宿主插件监听时用。</summary>
        public static HostEndpoint ForCurrentProcess(ControlTarget target) =>
            new HostEndpoint(target, HostInstanceIdentity.Current);

        public override string ToString() =>
            IsEmpty ? $"{Target}/<none>" : $"{Target}/{HostInstanceShort}";
    }
}
