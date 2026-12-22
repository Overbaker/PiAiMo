// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Diagnostics;
using AiMo.Common.Transport;

namespace AiMo.Common.Router
{
    /// <summary>
    /// 本进程的自述。Rhino 插件与 GH 插件**共用这一份实现** —— 各写一份必然长歪,
    /// 而长歪的那一侧会让同一个进程在发现结果里呈现成两个互不相关的实例。
    /// </summary>
    public static class HostInstanceReport
    {
        public static HostInstanceDescriptor ForCurrentProcess(
            ControlTarget kind, string productVersion, IEnumerable<HostDocumentDescriptor>? documents = null)
        {
            var descriptor = new HostInstanceDescriptor
            {
                HostInstanceId = HostInstanceIdentity.Current,
                HostInstanceShort = HostInstanceIdentity.CurrentShort,
                Kind = kind,
                State = HostInstanceState.Ready,
                ProductVersion = productVersion ?? "",
                Documents = documents == null
                    ? new List<HostDocumentDescriptor>()
                    : new List<HostDocumentDescriptor>(documents),
            };

            // PID 与启动时间只为让人对着任务管理器排查,**不参与任何身份校验**:
            // 操作系统会复用 PID,拿它当身份会让陈旧引用指向一个无关进程且校验通过。
            try
            {
                using Process self = Process.GetCurrentProcess();
                descriptor.ProcessId = self.Id;
                descriptor.ProcessStartUtc = self.StartTime.ToUniversalTime();
            }
            catch (Exception)
            {
                // 取不到进程信息不该让发现失败 —— 那只是排查用的附加信息。
                descriptor.ProcessId = 0;
            }

            descriptor.Lanes = DescribeLanes();
            return descriptor;
        }

        /// <summary>
        /// 把宿主自述**加工成一条发现结果**：补上端点身份、状态与完整 lane 列表。
        ///
        /// 🔴 **抽出来的理由是一处覆盖缺口**：这段逻辑原先内联在 `NamedPipeHostDiscovery` 里，
        /// 而发现在非 Windows 上恒空（设计如此）⇒ 本机跑不到它。实测：把其中的 lane 归一化整行删掉，
        /// **Router 的 274 个测试一个都不红**。纯逻辑住在只有真机才碰得到的类里，就等于没有覆盖。
        /// </summary>
        public static HostInstanceDescriptor AsDiscovered(
            HostInstanceDescriptor selfReport, ControlTarget target, string shortId)
        {
            if (selfReport == null) throw new ArgumentNullException(nameof(selfReport));
            selfReport.Kind = target;
            selfReport.HostInstanceShort = shortId ?? "";
            selfReport.State = HostInstanceState.Ready;
            // 宿主只报「登记了的」；「应该在但没在」在这一层补全为 NotAdvertised。
            selfReport.Lanes = HostLanes.Normalize(selfReport.Lanes, endpointResponded: true);
            return selfReport;
        }

        /// <summary>
        /// 端点在、却连不上或不回话时的发现结果。**这与「不在」是两件事**，所以仍然列出来。
        ///
        /// 完整 <c>HostInstanceId</c> 留空：没应答时只有端点名里的短身份，
        /// 拿短身份反推一个完整 Guid 就是伪造，而伪造出来的会被当真拿去路由。
        /// 每条 lane 记 <see cref="HostLaneState.Unknown"/> 而不是 `NotAdvertised`：
        /// 端点没应答时，「GH 没加载」与「它加载了但我们问不到」不可区分。
        /// </summary>
        public static HostInstanceDescriptor AsUnresponsive(ControlTarget target, string shortId) =>
            new HostInstanceDescriptor
            {
                Kind = target,
                State = HostInstanceState.Unresponsive,
                ProductVersion = "",
                Documents = new List<HostDocumentDescriptor>(),
                HostInstanceId = Guid.Empty,
                HostInstanceShort = shortId ?? "",
                ProcessId = 0,
                Lanes = HostLanes.Normalize(null, endpointResponded: false),
            };

        /// <summary>
        /// 本进程里各 lane 的发现状态。
        ///
        /// **只报观测到的事实**：登记了就是 <see cref="HostLaneState.Ready"/>，没登记就不在列表里 ——
        /// 「没登记」由**调用方**（Router）结合它已知的 lane 名单翻译成 <see cref="HostLaneState.NotAdvertised"/>。
        /// 宿主侧不去猜「Grasshopper 应该在但没在」：那需要知道「应该有哪些 lane」，
        /// 而那份名单属于 harness，不属于进程自述。
        ///
        /// 一个 provider 描述失败时**不整份失败**，只是那一条不出现 —— 与「没登记」同形，
        /// 这是有意的：两者对调用方的后续动作相同（这条 lane 现在用不了）。
        /// </summary>
        static List<HostLaneDescriptor> DescribeLanes()
        {
            var lanes = new List<HostLaneDescriptor>();
            foreach ((string key, Operations.CapabilityCatalog? catalog) in Operations.CapabilityRegistry.DescribeEach())
            {
                if (catalog == null) continue;
                lanes.Add(new HostLaneDescriptor
                {
                    Name = key,
                    State = HostLaneState.Ready,
                    CatalogHash = catalog.CatalogHash ?? "",
                    OperationCount = catalog.Operations?.Length ?? 0,
                });
            }
            return lanes;
        }
    }
}
