// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using AiMo.Common.Transport;
using Newtonsoft.Json;

namespace AiMo.Common.Router
{
    /// <summary>发现时观察到的实例状态。</summary>
    public static class HostInstanceState
    {
        /// <summary>端点在，`Status` 也应答了。</summary>
        public const string Ready = "Ready";

        /// <summary>
        /// 端点在，但探测超时。**与"不在"是两件事** —— 调用方对前者该等一等或换一个，
        /// 对后者该重新发现。合成一种就把这个区别抹掉了。
        /// </summary>
        public const string Unresponsive = "Unresponsive";
    }

    /// <summary>
    /// 发现结果里一份文档的解算态（只有 Grasshopper lane 会填）。
    ///
    /// `Ready` 只说明端点在、状态探测有应答，说明不了「派 mutating 活会不会超时」：
    /// 真机实测过同一 GH 实例上只读算子秒回而 mutating 算子超时，同时另一处报「文档仍在解算」。
    /// 调用方在派活**之前**要能问出这件事，而不是靠吃一次超时。
    /// </summary>
    public static class HostDocumentSolverState
    {
        /// <summary>解算已结束或已中止：可直接派活。</summary>
        public const string Idle = "Idle";

        /// <summary>正在解算：mutating 活会排队到本次解算之后，先别派。</summary>
        public const string Solving = "Solving";

        /// <summary>
        /// 从未开始过任何解算（前处理态且解算深度为 0）。**它不是忙**，与 <see cref="Idle"/> 一样可直接派活；
        /// 单列出来是因为它曾被误判成「正在解算」并白等 15 秒。
        /// </summary>
        public const string NeverSolved = "NeverSolved";
    }

    /// <summary>发现结果里的一个文档。</summary>
    public sealed class HostDocumentDescriptor
    {
        public Guid DocumentId { get; set; }
        public Guid? AssociatedRhinoDocumentId { get; set; }
        public string? AssociationSource { get; set; }

        public string DisplayName { get; set; } = "";

        /// <summary><see cref="HostDocumentSolverState"/> 之一；不适用的宿主（Rhino）留空。</summary>
        public string SolverState { get; set; } = "";

        /// <summary>
        /// 本文档当前的目标世代，与执行报告里的 <c>SkillRunTargetInfo.TargetGeneration</c> 同源。
        ///
        /// 外露它是为了让调用方在**第一次** mutating 调用之前就能给出正确的 <c>expectedGeneration</c>。
        /// 此前世代只出现在执行报告里，于是对任一目标的首次 mutating 调用必然吃一次
        /// <c>TargetGenerationMismatch</c> 再带世代重试 —— 2026-09-14 真机会话里
        /// <c>gh_create_document</c> 正是这样白赔了一个来回。
        ///
        /// <b>0 表示「本宿主不上报世代」，不是「世代为 0」。</b>世代自 1 起、只增不减，
        /// 所以 0 是安全哨兵：旧宿主与新宿主由此可区分，判据与 <see cref="HostInstanceDescriptor.Lanes"/>
        /// 对「未上报的 lane」用的是同一条 —— 缺席不等于已知。调用方 SHALL NOT 拿 0 去构造
        /// <c>expectedGeneration</c>，而应回落到既有的「先被拒、再带世代重试」路径。
        ///
        /// 它是一次**观察**，不是锁：读到之后、调用之前若有别的执行推进了目标，
        /// 既有的 <c>TargetGenerationMismatch</c> 拒绝与修复规则照常适用。
        /// </summary>
        public long TargetGeneration { get; set; }

        /// <summary>
        /// 已保存到磁盘的文档的绝对文件路径（Rhino：<c>RhinoDoc.Path</c>；GH：<c>GH_Document.FilePath</c>）。
        /// 未保存、路径为空或非绝对路径时为 null。
        ///
        /// 2026-09-24 用户决定（design-workflow 8.4「路径来源方案①」）：画布上的 .3dm/.gh 资源只需一个路径引用，
        /// 路径由宿主在发现时上报，云端只能引用设备自己报告过的路径。它是一次观察，不参与任何身份校验。
        ///
        /// <b>null 时不写出该字段</b>（与本类其余字段「显式写 null」不同）：旧 Router 以
        /// <see cref="ControlJson"/> 拒绝未映射字段，省略它才能让未保存文档在新宿主 + 旧 Router 组合下仍被发现。
        /// 已保存文档仍需与宿主同批升级 Router。
        /// </summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public string? FilePath { get; set; }

        /// <summary>
        /// 文档是否有未保存的修改（Rhino：<c>RhinoDoc.Modified</c>；GH：<c>GH_Document.IsModified</c>）。
        /// null 表示宿主未上报，不等于 false；与 <see cref="FilePath"/> 一样，null 时不写出字段。
        /// 在现有发现的 UI 线程回调内只读，不改宿主标志、不推进目标世代。
        /// 上报此字段的宿主需与 Router 同批升级。
        /// </summary>
        [JsonProperty(NullValueHandling = NullValueHandling.Ignore)]
        public bool? Modified { get; set; }

        /// <summary>把宿主给出的路径归一成 <see cref="FilePath"/>：只接受非空、无控制字符、长度 ≤ 4096 的绝对路径。</summary>
        public static string? SavedFilePath(string? path)
        {
            if (string.IsNullOrWhiteSpace(path) || path!.Length > 4096) return null;
            foreach (char c in path)
            {
                if (char.IsControl(c)) return null;
            }
            // 与云端 DeviceFilePath 规则一致：盘符绝对路径、UNC 或 POSIX 绝对路径；`C:foo` 这类盘符相对路径不算。
            bool drive = path.Length >= 3 && char.IsLetter(path[0]) && path[1] == ':' && (path[2] == '\\' || path[2] == '/');
            bool unc = path.Length >= 3 && path[0] == '\\' && path[1] == '\\' && path[2] != '\\' && path[2] != '/';
            return drive || unc || path[0] == '/' ? path : null;
        }
    }

    /// <summary>
    /// 一个宿主实例。
    ///
    /// <see cref="ProcessId"/> 只用来给人对着任务管理器排查，**不参与任何身份校验** ——
    /// 操作系统会复用 PID，拿它当身份会让陈旧引用指向一个无关进程且校验通过。
    ///
    /// 文档只在**已保存**时带 <see cref="HostDocumentDescriptor.FilePath"/>（2026-09-24 用户决定的路径来源方案①，
    /// 取代先前「发现不含文件路径」的约定）；未保存文档不带路径，只能作为实时文档引用。
    /// </summary>
    public sealed class HostInstanceDescriptor
    {
        /// <summary>
        /// 完整身份。**探测超时时为空** —— 那时只有端点名里的短身份可用,
        /// 而拿短身份反推一个完整 Guid 就是伪造:伪造出来的会被当真拿去路由。
        /// </summary>
        public Guid HostInstanceId { get; set; }

        /// <summary>
        /// 短身份,**恒有值**(来自端点名)。不应答的实例只有它,因此排序与人读都以它为准。
        /// </summary>
        public string HostInstanceShort { get; set; } = "";

        public ControlTarget Kind { get; set; }

        /// <summary><see cref="HostInstanceState"/> 之一。</summary>
        public string State { get; set; } = "";

        public int ProcessId { get; set; }

        public DateTimeOffset ProcessStartUtc { get; set; }

        public string ProductVersion { get; set; } = "";

        public List<HostDocumentDescriptor> Documents { get; set; } = new List<HostDocumentDescriptor>();

        /// <summary>
        /// 本实例里各 lane 的发现状态。**叠在自述上，不另加动词** ——
        /// 本文件顶部那条设计说明（「发现流程只用这一条就能把管道名对应到具体进程」）同样适用于
        /// 「你有哪些 lane」：它和「你是谁」本该是同一次往返。
        ///
        /// 旧宿主不上报 ⇒ 空列表。调用方**不得**把空列表读成「没有任何 lane」，
        /// 那与「这个宿主还不会说这件事」不可区分；判据见 <see cref="HostLaneState.Unknown"/>。
        /// </summary>
        public List<HostLaneDescriptor> Lanes { get; set; } = new List<HostLaneDescriptor>();
    }
}
