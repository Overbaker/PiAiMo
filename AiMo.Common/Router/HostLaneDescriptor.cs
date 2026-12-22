// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using Newtonsoft.Json;

namespace AiMo.Common.Router
{
    /// <summary>
    /// 一条 lane 在**发现面**上的状态。
    ///
    /// 🔴 存在的理由是一个鸡生蛋（2026-08-31 真机实测）：`describe_capabilities` 只注册在 Rhino 目录里，
    /// 经 Grasshopper 通道问会得到 `OperationNotFound` —— 与「拼错算子名」**完全同形**。
    /// 于是调用方无法区分这两件事：
    ///
    /// | 真实情况 | 从前的回答 |
    /// |---|---|
    /// | 算子不存在（拼错 / 版本不对） | `OperationNotFound` |
    /// | 算子存在，但 Grasshopper 没开 | `OperationNotFound` |
    ///
    /// 第二种**有解**（让用户开一下 Grasshopper，实测 `run_command` 的 `!_Grasshopper` 可行），
    /// 第一种无解。两者同形 ⇒ 调用方只能猜，或者放弃 GH lane 落回 C# 逃生舱。
    ///
    /// **问题不在「GH 必须先开」这条前提**（那是合理的：GH 算子作用于画布，没开就没有画布），
    /// 而在**这条前提没有被表达出来**。本类型就是把它表达出来。
    /// </summary>
    public sealed class HostLaneDescriptor
    {
        /// <summary>lane 名。今天是 <c>AiMo.Rhino</c> / <c>AiMo.Grasshopper</c>，与登记用的 provider key 同源。</summary>
        public string Name { get; set; } = "";

        /// <summary><see cref="HostLaneState"/> 之一。</summary>
        public string State { get; set; } = "";

        /// <summary>
        /// 该 lane 的算子目录哈希。**它是版本门槛的凭据** —— harness 内置清单，用它核对宿主是不是同一版本。
        /// 覆盖 Name/Version/Scope/Mutability/Schema（见 <c>OperationSchema.DispatchFingerprint</c>）。
        /// 状态非 <see cref="HostLaneState.Ready"/> 时为空。
        /// </summary>
        public string CatalogHash { get; set; } = "";

        /// <summary>算子条数。给人读的量级参考，**不参与门槛判定** —— 条数相同不代表内容相同。</summary>
        public int OperationCount { get; set; }

        // —— UI 线程观测（host-integration 12.2 ← I7 / sweep 11.17 剩余一半）——
        //
        // `Ready` 只说明「端点在、Status 应答了」；UI 线程被命令提示或一次卡住的执行占住时它照样是 Ready，
        // 而派活会超时。下面三个值是**观测**，不是状态：只由该 lane 自己的 UI 线程调度器记录，
        // 在本次 Status 探测自己的 UI 往返**之前**取样（否则第一项恒≈0），单位毫秒，是取样时刻的年龄。
        // 目前只有 Rhino lane 上报；**null 时不写出该字段**（旧 Router 以 ControlJson 拒未映射字段，
        // 与 HostDocumentDescriptor.FilePath 同一条兼容规则）⇒ 未上报、从未观测到与旧宿主三者同形。
        // 判据交给调用方：例如 UiThreadBusyMs 或 UiThreadWaitingMs 超过数秒 ⇒ 此刻派活大概率超时。

        /// <summary>距该 lane 上一个投到 UI 线程的委托**执行完毕**过了多少毫秒。null = 自加载以来尚无观测。</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public long? UiThreadLastRanMs { get; set; }

        /// <summary>已投递、**尚未开始**执行的委托中最老那个已等了多少毫秒。null = 没有在等的委托。</summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public long? UiThreadWaitingMs { get; set; }

        /// <summary>
        /// 已开始、**尚未结束**的委托中最老那个已跑了多少毫秒。null = 没有在跑的委托。
        /// 典型的大值：一次执行在 UI 线程上停在等输入的命令提示里 —— 此时 UI 线程仍在泵消息（探测能应答），
        /// 但单写执行队列被它占着。
        /// </summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public long? UiThreadBusyMs { get; set; }
    }

    /// <summary>
    /// lane 的状态取值。**判据是「这个状态我们能不能观测到」**，所以只有三个。
    ///
    /// 外部评审曾建议拆成 observed / ready / failed / conflicting / notObserved 五到六态。
    /// 那个建议指出的问题是对的 —— 「缺席」确实可能意味着未安装、未加载、初始化失败、版本不兼容…… ——
    /// 但把猜测编码成状态名只是把猜测搬了个地方。这里只留**我们真能分辨**的三种。
    /// </summary>
    public static class HostLaneState
    {
        /// <summary>该 lane 在本实例里已登记，且端点可达。可以直接调。</summary>
        public const string Ready = "Ready";

        /// <summary>
        /// 端点可达，但该 lane 没有登记自己。
        /// **最可能的形态是「插件没加载」**（例如用户没开 Grasshopper），但我们只声明观测到的事实：
        /// 它没上报。补救话术归 harness —— 写进契约会让契约随逃生舱的守卫一起腐烂。
        /// </summary>
        public const string NotAdvertised = "NotAdvertised";

        /// <summary>端点不可达（Rhino 没起 / Router 连不上）。此时**任何** lane 的有无都不可知。</summary>
        public const string Unknown = "Unknown";
    }

    /// <summary>
    /// lane 名的**单一来源**。此前两个插件各写一份字符串字面量，而 Router 要判断「谁没上报」
    /// 就得再写第三份 —— 三份字面量之间的漂移不会有任何测试变红。
    /// </summary>
    public static class HostLaneNames
    {
        public const string Rhino = "AiMo.Rhino";
        public const string Grasshopper = "AiMo.Grasshopper";

        /// <summary>
        /// 一个 Rhino 进程里**应当**存在的 lane。它不是「harness 的清单」——
        /// 那份清单管的是「有哪些算子」；这里只管「这个进程里有哪几条 lane 可能存在」，
        /// 而那与 <see cref="Transport.ControlTarget"/> 的宿主取值一一对应。
        /// </summary>
        public static readonly string[] Expected = { Rhino, Grasshopper };
    }

    /// <summary>lane 列表的归一化：把「没上报」翻译成可读的状态。</summary>
    public static class HostLanes
    {
        /// <summary>
        /// 把宿主上报的 lane 列表补全为**完整**列表。
        ///
        /// 宿主侧刻意只报观测到的事实（登记了就报），**不报「谁应该在但没在」** ——
        /// 那需要知道「应该有哪些」，而那份知识在这一层而不在进程自述里。
        ///
        /// <paramref name="endpointResponded"/> 为 false 时全部记 <see cref="HostLaneState.Unknown"/>：
        /// 端点没应答时，「Grasshopper 没加载」与「它加载了但我们问不到」不可区分，
        /// 而这两者要采取的动作完全不同。把它们压成同一个 `NotAdvertised` 就是在猜。
        /// </summary>
        public static List<HostLaneDescriptor> Normalize(
            IEnumerable<HostLaneDescriptor>? advertised, bool endpointResponded)
        {
            var byName = new Dictionary<string, HostLaneDescriptor>(StringComparer.Ordinal);
            if (advertised != null)
            {
                foreach (HostLaneDescriptor lane in advertised)
                {
                    if (lane != null && !string.IsNullOrEmpty(lane.Name)) byName[lane.Name] = lane;
                }
            }

            var result = new List<HostLaneDescriptor>(HostLaneNames.Expected.Length);
            foreach (string name in HostLaneNames.Expected)
            {
                if (byName.TryGetValue(name, out HostLaneDescriptor existing))
                {
                    result.Add(existing);
                    byName.Remove(name);
                    continue;
                }
                result.Add(new HostLaneDescriptor
                {
                    Name = name,
                    State = endpointResponded ? HostLaneState.NotAdvertised : HostLaneState.Unknown,
                });
            }

            // 上报了但不在 Expected 里的照样保留：将来新增 lane 时，旧版 Router 不该把它吞掉。
            foreach (HostLaneDescriptor extra in byName.Values) result.Add(extra);
            return result;
        }
    }
}
