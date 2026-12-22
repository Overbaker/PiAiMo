// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Router;
using AiMo.Common.Transport;
using Newtonsoft.Json.Linq;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 发现面外露目标世代的不变量。
    ///
    /// 被保护的那件事：**调用方要能在第一次 mutating 调用之前就给出正确的 `expectedGeneration`**。
    /// 2026-09-14 真机会话里 `gh_create_document` 因为发现结果不带世代而必然吃了一次
    /// `TargetGenerationMismatch`，再带 `expectedGeneration: 1` 重试才成功 —— 那一个来回是设计
    /// 决定的，不是偶发。
    ///
    /// 第二件事：**「不上报」与「世代 1」不可合并**。世代自 1 起，所以缺省 0 是可区分的哨兵；
    /// 把二者压成同一个值，调用方就会拿一个凭空猜的世代去写，而写成功与否取决于运气。
    /// </summary>
    public class DiscoveryTargetGenerationTests
    {
        /// <summary>未保存状态保留 true/false/未知三态，且不改变路径或目标世代。</summary>
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        [InlineData(null)]
        public void ModifiedRoundTripsWithoutChangingPathOrGeneration(bool? modified)
        {
            HostDocumentDescriptor document = new HostDocumentDescriptor
            {
                DocumentId = System.Guid.NewGuid(),
                FilePath = @"C:\Projects\model.3dm",
                TargetGeneration = 7,
                Modified = modified,
            };

            string json = ControlJson.Serialize(document);
            JObject wire = JObject.Parse(json);
            Assert.Null(wire.Property("modified"));
            if (modified.HasValue)
            {
                Assert.Equal(JTokenType.Boolean, wire["Modified"]!.Type);
                Assert.Equal(modified.Value, wire["Modified"]!.Value<bool>());
            }
            else
            {
                Assert.Null(wire.Property("Modified"));
            }

            HostDocumentDescriptor back = Assert.IsType<HostDocumentDescriptor>(ControlJson.Deserialize<HostDocumentDescriptor>(json));
            Assert.Equal(modified, back.Modified);
            Assert.Equal(document.FilePath, back.FilePath);
            Assert.Equal(7, back.TargetGeneration);
            Assert.Equal(modified, document.Modified);
            Assert.Equal(7, document.TargetGeneration);
            Assert.Equal(json, ControlJson.Serialize(back));
        }

        /// <summary>旧宿主缺字段或显式 null 都表示未知；再次写出时省略，不补成 false。</summary>
        [Theory]
        [InlineData("{}")]
        [InlineData("{\"Modified\":null}")]
        public void UnreportedModifiedIsUnknownAndOmitted(string json)
        {
            Assert.Null(new HostDocumentDescriptor().Modified);
            HostDocumentDescriptor document = Assert.IsType<HostDocumentDescriptor>(ControlJson.Deserialize<HostDocumentDescriptor>(json));

            Assert.Null(document.Modified);
            JObject wire = JObject.Parse(ControlJson.Serialize(document));
            Assert.Null(wire.Property("modified"));
            Assert.Null(wire.Property("Modified"));
            Assert.Null(wire.Property("FilePath"));
            Assert.Equal(0, document.TargetGeneration);
        }

        /// <summary>
        /// 旧宿主不会填这个字段，反序列化后必须落在 0 上，而不是 1。
        /// </summary>
        [Fact]
        public void AHostThatDoesNotReportGenerationLeavesTheSentinelNotGenerationOne()
        {
            HostDocumentDescriptor fresh = new HostDocumentDescriptor();
            Assert.Equal(0, fresh.TargetGeneration);

            // 旧宿主的报文里根本没有这个键。
            HostDocumentDescriptor legacy = Assert.IsType<HostDocumentDescriptor>(ControlJson.Deserialize<HostDocumentDescriptor>(
                "{\"DocumentId\":\"9bc0929f-f538-4457-8b0d-507e1692c078\",\"DisplayName\":\"unnamed\",\"SolverState\":\"Idle\"}"));

            Assert.Equal(0, legacy.TargetGeneration);
            Assert.NotEqual(1, legacy.TargetGeneration);
        }

        /// <summary>
        /// 世代要原样过线：发现侧读到的数字与执行报告里的必须是同一个，否则「同源」这条就名存实亡。
        /// </summary>
        [Theory]
        [InlineData(1L)]
        [InlineData(2L)]
        [InlineData(long.MaxValue)]
        public void AReportedGenerationSurvivesTheRoundTripExactly(long generation)
        {
            HostDocumentDescriptor document = new HostDocumentDescriptor
            {
                DocumentId = System.Guid.NewGuid(),
                DisplayName = "unnamed",
                SolverState = HostDocumentSolverState.Idle,
                TargetGeneration = generation,
            };

            string json = ControlJson.Serialize(document);
            HostDocumentDescriptor back = Assert.IsType<HostDocumentDescriptor>(ControlJson.Deserialize<HostDocumentDescriptor>(json));

            Assert.Equal(generation, back.TargetGeneration);
            Assert.Equal(json, ControlJson.Serialize(back));
        }

        /// <summary>
        /// 整份实例自述的往返：新增字段不得破坏既有键，也不得让实例层丢文档。
        /// </summary>
        [Fact]
        public void InstanceDiscoveryCarriesEachDocumentsGenerationWithoutDisturbingExistingFields()
        {
            HostInstanceDescriptor instance = new HostInstanceDescriptor
            {
                HostInstanceId = System.Guid.NewGuid(),
                HostInstanceShort = "b6da1d05",
                Kind = ControlTarget.Grasshopper,
                State = HostInstanceState.Ready,
                ProductVersion = "8.0",
            };
            instance.Documents.Add(new HostDocumentDescriptor { DocumentId = System.Guid.NewGuid(), DisplayName = "a", SolverState = HostDocumentSolverState.Idle, TargetGeneration = 7 });
            instance.Documents.Add(new HostDocumentDescriptor { DocumentId = System.Guid.NewGuid(), DisplayName = "b", SolverState = HostDocumentSolverState.NeverSolved });

            HostInstanceDescriptor back = Assert.IsType<HostInstanceDescriptor>(ControlJson.Deserialize<HostInstanceDescriptor>(ControlJson.Serialize(instance)));

            Assert.Equal(2, back.Documents.Count);
            Assert.Equal(7, back.Documents[0].TargetGeneration);
            Assert.Equal(HostDocumentSolverState.Idle, back.Documents[0].SolverState);
            Assert.Equal("a", back.Documents[0].DisplayName);
            // 第二份没被推进过，仍是「不上报」而不是「世代 1」。
            Assert.Equal(0, back.Documents[1].TargetGeneration);
            Assert.Equal(HostDocumentSolverState.NeverSolved, back.Documents[1].SolverState);
        }
    }
}
