// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using AiMo.Common.Router;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// lane 发现面的不变量。
    ///
    /// 被保护的那件事：**调用方必须能区分「算子不存在」与「插件没加载」**。
    /// 真机实测过它们从前完全同形（都是 `OperationNotFound`），而第二种有解、第一种无解。
    /// </summary>
    public class HostLaneDiscoveryTests
    {
        static HostLaneDescriptor Advertised(string name, string hash = "h", int count = 3) =>
            new HostLaneDescriptor
            {
                Name = name, State = HostLaneState.Ready, CatalogHash = hash, OperationCount = count,
            };

        [Fact]
        public void AnEndpointThatAnsweredButOmittedALaneReportsItAsNotAdvertised()
        {
            List<HostLaneDescriptor> lanes = HostLanes.Normalize(
                new[] { Advertised(HostLaneNames.Rhino) }, endpointResponded: true);

            HostLaneDescriptor gh = lanes.Single(l => l.Name == HostLaneNames.Grasshopper);
            Assert.Equal(HostLaneState.NotAdvertised, gh.State);
            Assert.Equal("", gh.CatalogHash);
            Assert.Equal(HostLaneState.Ready, lanes.Single(l => l.Name == HostLaneNames.Rhino).State);
        }

        /// <summary>
        /// 🔴 端点没应答时**每条** lane 都是 `Unknown`，不是 `NotAdvertised`。
        /// 「GH 没加载」与「它加载了但我们问不到」要采取的动作完全不同：前者让用户开 GH，
        /// 后者先解决连接。压成同一个状态就是在猜。
        /// </summary>
        [Fact]
        public void AnEndpointThatDidNotAnswerReportsEveryLaneAsUnknown()
        {
            List<HostLaneDescriptor> lanes = HostLanes.Normalize(null, endpointResponded: false);
            Assert.Equal(HostLaneNames.Expected.Length, lanes.Count);
            Assert.All(lanes, l => Assert.Equal(HostLaneState.Unknown, l.State));
        }

        /// <summary>
        /// 旧宿主一条都不上报，而端点是通的 ⇒ 全部 `NotAdvertised`。
        /// 这**恰好是对的**：它确实没有向我们上报任何 lane。不需要为「旧版本」另设一个状态 ——
        /// 调用方要采取的动作与「新宿主但插件没加载」相同。
        /// </summary>
        [Fact]
        public void AnOlderHostThatAdvertisesNothingIsNotAdvertisedRatherThanUnknown()
        {
            List<HostLaneDescriptor> lanes = HostLanes.Normalize(
                Array.Empty<HostLaneDescriptor>(), endpointResponded: true);
            Assert.All(lanes, l => Assert.Equal(HostLaneState.NotAdvertised, l.State));
        }

        /// <summary>
        /// 上报了 `Expected` 之外的 lane 时**不得吞掉**：将来新增 lane，旧版 Router 也该把它透出去，
        /// 否则升级顺序会决定用户看得见什么。
        /// </summary>
        [Fact]
        public void AnUnknownLaneNameSurvivesNormalization()
        {
            List<HostLaneDescriptor> lanes = HostLanes.Normalize(
                new[] { Advertised(HostLaneNames.Rhino), Advertised("AiMo.Future") },
                endpointResponded: true);
            Assert.Contains(lanes, l => l.Name == "AiMo.Future" && l.State == HostLaneState.Ready);
        }

        /// <summary>
        /// lane 名只有一处来源，且**与工程名同源**：登记用的 key 就是工程/程序集名。
        ///
        /// 断言从 <c>RepoLayout</c> 派生而不是写字面量 —— M0 的 `RepoLayoutGuardTests` 会拦下写死的
        /// 工程目录名，理由是改名时它们会一起变红而无法区分「改名漏了」与「守卫自己过期了」。
        /// 这条守卫当场抓到过本测试的第一版。
        /// </summary>
        [Fact]
        public void LaneNamesComeFromASingleSourceAndTrackTheProjectNames()
        {
            Assert.Equal(
                new[]
                {
                    AiMo.TestSupport.RepoLayout.ProjectName(AiMo.TestSupport.RepoProject.Rhino),
                    AiMo.TestSupport.RepoLayout.ProjectName(AiMo.TestSupport.RepoProject.Grasshopper),
                },
                HostLaneNames.Expected);
        }

        /// <summary>
        /// 🔴 `describe_capabilities@1.0.0` 在本 change 里**一字不改**。
        ///
        /// 我原打算把它挪进一个 `Host` scope 的共享组，被源码核实推翻：`OperationHost.Execute`
        /// 在 scope 检查之后**无条件**解析目标，而 Rhino 适配器要求非空 `RhinoDocumentId` ——
        /// 改 scope 只会把「要文档」换成另一种失败，且违反「现有算子行为逐条不变」。
        /// 发现面因此走**控制面自述**（`Status` 的 `Lanes`），不动算子目录。
        ///
        /// 这条守卫钉住那个决定：源码里 `describe_capabilities` 仍在 `RhinoDocument` scope 的组里，
        /// 且全仓只注册一处。若将来有人改动它，应当先回到 design.md DEC-1 重新论证。
        /// </summary>
        [Fact]
        public void DescribeCapabilitiesStaysExactlyWhereItWas()
        {
            string path = System.IO.Path.Combine(
                AiMo.TestSupport.RepoLayout.DirectoryOf(AiMo.TestSupport.RepoProject.Rhino),
                "Operations", "AutomationHistoryViewportOperations.cs");
            Assert.True(System.IO.File.Exists(path), $"缺少 {path}");
            string source = System.IO.File.ReadAllText(path);

            Assert.Contains("\"describe_capabilities\", \"1.0.0\"", source, StringComparison.Ordinal);
            Assert.Contains("TargetScopeSelector.RhinoDocument", source, StringComparison.Ordinal);

            // 全仓恰好一处注册：重复注册会破坏「每条操作恰好注册一次」，
            // 也会让上游对等报告多出一条。
            int sites = AiMo.TestSupport.RepoLayout.RepositorySources()
                .Where(f => !f.Contains("Tests"))
                .Count(f => System.IO.File.ReadAllText(f).Contains("\"describe_capabilities\", \"", StringComparison.Ordinal));
            Assert.Equal(1, sites);
        }

        /// <summary>
        /// 一条发现结果**必须**带完整 lane 列表 —— 这是发现面存在的全部意义。
        ///
        /// 🔴 这条测试是为了填一个真实的覆盖缺口：该逻辑原先内联在 `NamedPipeHostDiscovery` 里，
        /// 而发现在非 Windows 上恒空 ⇒ 本机跑不到。实测把归一化整行删掉，Router 的 274 个测试
        /// **一个都不红**。抽到 `HostInstanceReport` 之后才有了这条能证伪的用例。
        /// </summary>
        [Fact]
        public void ADiscoveredInstanceAlwaysCarriesTheFullLaneList()
        {
            var selfReport = new HostInstanceDescriptor
            {
                HostInstanceId = Guid.NewGuid(),
                Lanes = new List<HostLaneDescriptor> { Advertised(HostLaneNames.Rhino) },
            };

            HostInstanceDescriptor discovered = HostInstanceReport.AsDiscovered(
                selfReport, AiMo.Common.Transport.ControlTarget.Rhino, "abcd1234");

            Assert.Equal(HostInstanceState.Ready, discovered.State);
            Assert.Equal("abcd1234", discovered.HostInstanceShort);
            Assert.Equal(HostLaneNames.Expected.Length, discovered.Lanes.Count);
            Assert.Equal(HostLaneState.NotAdvertised,
                discovered.Lanes.Single(l => l.Name == HostLaneNames.Grasshopper).State);
        }

        /// <summary>
        /// 没应答的实例仍然被列出（「它在但没应答」与「它走了」要采取的动作不同），
        /// 但完整身份留空 —— 拿短身份反推 Guid 就是伪造，而伪造出来的会被当真拿去路由。
        /// </summary>
        [Fact]
        public void AnUnresponsiveInstanceIsListedWithoutAForgedIdentity()
        {
            HostInstanceDescriptor unresponsive = HostInstanceReport.AsUnresponsive(
                AiMo.Common.Transport.ControlTarget.Grasshopper, "beef0001");

            Assert.Equal(Guid.Empty, unresponsive.HostInstanceId);
            Assert.Equal("beef0001", unresponsive.HostInstanceShort);
            Assert.Equal(HostInstanceState.Unresponsive, unresponsive.State);
            Assert.All(unresponsive.Lanes, l => Assert.Equal(HostLaneState.Unknown, l.State));
        }

        /// <summary>归一化必须幂等 —— 补全过的列表再补一次不该变形。</summary>
        [Fact]
        public void NormalizationIsIdempotent()
        {
            List<HostLaneDescriptor> once = HostLanes.Normalize(
                new[] { Advertised(HostLaneNames.Rhino) }, endpointResponded: true);
            List<HostLaneDescriptor> twice = HostLanes.Normalize(once, endpointResponded: true);
            Assert.Equal(
                once.Select(l => l.Name + ":" + l.State),
                twice.Select(l => l.Name + ":" + l.State));
        }
    }
}
