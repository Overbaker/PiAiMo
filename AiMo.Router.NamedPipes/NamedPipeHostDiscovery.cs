// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common;
using System.Diagnostics;
using AiMo.Common.Router;
using AiMo.Common.Transport;
using AiMo.Router.Core.Abstractions;
using AiMo.Compile.Connect;

namespace AiMo.Router.NamedPipes
{
    /// <summary>
    /// 基于管道目录枚举的实例发现。
    ///
    /// Windows 把命名管道以文件形式暴露在 <c>\\.\pipe\</c> 下,所以"谁在监听"是可以直接读出来的,
    /// 不需要宿主主动注册。**这不是投机**:真机实测(2026-07-30, .NET 8.0.29)723 条里 507 条名字含
    /// Windows 文件名非法字符(大量 <c>Winsock2\…</c> 带反斜杠),<c>GetFiles</c> 与懒枚举都没有抛异常;
    /// 整次枚举 p95 4.87 ms。而同名开 4 个监听实例在目录里**只出现一条**,故这里不需要额外去重。
    ///
    /// 被否掉的方案是"宿主向 router 注册 + 租约 + 续期":它宣称解决的 TOCTOU 竞态它自己也没解决
    /// (它的租约同样只是发现证据,精确连接失败才是权威),却要多一条管道、一套帧、两个插件里的定时器,
    /// 而且 router 非守护 —— 每次拉起都有一段"还没人注册"的空窗,枚举没有这个洞。
    /// </summary>
    public sealed class NamedPipeHostDiscovery : IHostDiscovery
    {
        /// <summary>
        /// 单个实例的探测上限。一个卡住的宿主不能拖垮整次发现 —— 它会被列成
        /// <see cref="HostInstanceState.Unresponsive"/> 而不是让调用方等到超时。
        /// </summary>
        public const int ProbeTimeoutMilliseconds = 500;

        const string PipeDirectory = @"\\.\pipe\";

        static readonly ControlTarget[] HostTargets = { ControlTarget.Rhino, ControlTarget.Grasshopper };

        public async Task<IReadOnlyList<HostInstanceDescriptor>> ListInstancesAsync(
            CancellationToken cancellationToken)
        {
            string[] pipes = EnumeratePipes();
            var probes = new List<Task<HostInstanceDescriptor?>>();

            foreach (ControlTarget target in HostTargets)
            {
                string prefix = ControlPipeNames.InstancePrefixForCurrentUser(target);
                foreach (string pipe in pipes)
                {
                    if (!pipe.StartsWith(prefix, StringComparison.Ordinal)) continue;
                    if (!ControlPipeNames.TryParseInstance(target, Environment.UserName, pipe, out _)) continue;

                    probes.Add(ProbeAsync(target, pipe, cancellationToken));
                }
            }

            HostInstanceDescriptor?[] probed = await Task.WhenAll(probes).ConfigureAwait(false);

            // 确定性排序:同一组实例每次都要给出同一个顺序,否则调用方无法比对两次发现的差异。
            return probed
                .Where(d => d != null)
                .Select(d => d!)
                .OrderBy(d => d.Kind)
                .ThenBy(d => d.HostInstanceShort, StringComparer.Ordinal)
                .ToList();
        }

        /// <summary>
        /// 列出管道目录。非 Windows 上恒空 —— 那里本就没有宿主,不必让调用方为平台分岔。
        /// 目录读失败必须显式失败，不能伪装成已确认没有宿主。
        /// </summary>
        static string[] EnumeratePipes(Func<string, string[]>? enumerate = null)
        {
            if (enumerate == null && !OperatingSystem.IsWindows()) return Array.Empty<string>();

            // Failure must propagate: an empty successful list is now absence evidence.
            string[] full = (enumerate ?? Directory.GetFiles)(PipeDirectory);
            var names = new string[full.Length];
            for (int i = 0; i < full.Length; i++) names[i] = full[i].Substring(PipeDirectory.Length);
            return names;
        }

        static async Task<HostInstanceDescriptor?> ProbeAsync(
            ControlTarget target, string pipeName, CancellationToken cancellationToken)
        {
            if (!ControlPipeNames.TryParseInstance(target, Environment.UserName, pipeName, out string shortId))
            {
                return null;
            }

            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(ProbeTimeoutMilliseconds);

            try
            {
                await using ControlPipeClient control = await ControlPipeClient
                    .ConnectAsync(pipeName, timeout.Token).ConfigureAwait(false);

                HostInstanceDescriptor? instance = await control
                    .GetInstanceAsync(timeout.Token).ConfigureAwait(false);

                if (instance == null) return Unresponsive(target, shortId);

                // 宿主自报的身份必须与端点名对得上。对不上说明有人在冒名监听,或者名字是陈旧的;
                // 两种情况都不能把它当成一个可寻址的实例交出去。
                if (!string.Equals(ShortId.Of(instance.HostInstanceId), shortId, StringComparison.Ordinal))
                {
                    return Unresponsive(target, shortId);
                }

                // 加工逻辑住在 AiMo.Common（HostInstanceReport.AsDiscovered）而不是这里：
                // 发现在非 Windows 上恒空，内联在这个类里的纯逻辑本机永远跑不到。
                return HostInstanceReport.AsDiscovered(instance, target, shortId);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception)
            {
                // 端点在却连不上或不回话。**这与"不在"是两件事**,所以仍然列出来并带上 handle ——
                // 调用方据此知道"它在,但没应答",而那与"它走了"要采取的动作完全不同。
                return Unresponsive(target, shortId);
            }
        }

        /// <summary>
        /// 没应答时只能给出端点名里的短身份,给不出完整 Guid。用它填 <c>HostInstanceId</c> 会造出一个
        /// 假身份,而假身份会被当真去路由。这里留空,让调用方只能重新发现而不能凭它寻址。
        /// </summary>
        static HostInstanceDescriptor Unresponsive(ControlTarget target, string shortId) =>
            HostInstanceReport.AsUnresponsive(target, shortId);
    }
}
