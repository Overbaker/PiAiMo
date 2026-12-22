// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using CsCheck;
using Xunit;
using AiMo.Common.Session;
using AiMo.Common.Targeting;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// task 4.7:handle 与它周围两份身份来源的一致性。
    ///
    /// 这里盯的是**两种自相矛盾的输入都不许安静通过**:同一次请求里 handle 与选择器各指一个目标;
    /// 宿主在 Rhino 会话里回一份带 GH 组件的元数据。两者原先都会被接受 ——
    /// 前者取决于哪条代码路径先读到,后者靠把组件段丢掉,拼出一个规范但指错的 handle。
    /// </summary>
    public class TargetHandlePolicyTests
    {
        static TargetHandle Rhino(Guid host, Guid document) =>
            TargetHandle.Create(TargetKind.Rhino, host, document, Guid.Empty, ControlSessionId.New());

        static TargetHandle Grasshopper(Guid host, Guid document, Guid component) =>
            TargetHandle.Create(TargetKind.Grasshopper, host, document, component, ControlSessionId.New());

        [Fact]
        public void SelectorsThatRestateTheHandle_Agree()
        {
            var host = Guid.NewGuid();
            var document = Guid.NewGuid();
            var component = Guid.NewGuid();

            Assert.True(TargetHandlePolicy.AgreesWith(
                Rhino(host, document),
                new SkillRunTargetSelector { Kind = TargetKind.Rhino, RhinoDocumentId = document },
                host, out _));

            Assert.True(TargetHandlePolicy.AgreesWith(
                Grasshopper(host, document, component),
                new SkillRunTargetSelector
                {
                    Kind = TargetKind.Grasshopper,
                    DocumentId = document,
                    InstanceId = component,
                    // GH handle 的文档段是画布文档;宿主 Rhino 文档在 handle 里没有对应段,故不参与比对。
                    RhinoDocumentId = Guid.NewGuid(),
                },
                host, out _));
        }

        /// <summary>空 Guid 是「未指定」而不是「指定为空」—— 本条约束的是**同时出现**的那些段。</summary>
        [Fact]
        public void UnspecifiedSelectors_DoNotConstrainTheHandle()
        {
            Assert.True(TargetHandlePolicy.AgreesWith(
                Rhino(Guid.NewGuid(), Guid.NewGuid()),
                new SkillRunTargetSelector { Kind = TargetKind.Rhino },
                Guid.Empty, out _));
        }

        [Fact]
        public void EverySharedSegment_IsCompared()
        {
            var host = Guid.NewGuid();
            var document = Guid.NewGuid();
            var component = Guid.NewGuid();
            TargetHandle handle = Grasshopper(host, document, component);

            Assert.False(TargetHandlePolicy.AgreesWith(
                handle,
                new SkillRunTargetSelector { Kind = TargetKind.Rhino, RhinoDocumentId = document },
                host, out _));
            Assert.False(TargetHandlePolicy.AgreesWith(
                handle,
                new SkillRunTargetSelector { Kind = TargetKind.Grasshopper, DocumentId = document, InstanceId = component },
                Guid.NewGuid(), out _));
            Assert.False(TargetHandlePolicy.AgreesWith(
                handle,
                new SkillRunTargetSelector { Kind = TargetKind.Grasshopper, DocumentId = Guid.NewGuid(), InstanceId = component },
                host, out _));
            Assert.False(TargetHandlePolicy.AgreesWith(
                handle,
                new SkillRunTargetSelector { Kind = TargetKind.Grasshopper, DocumentId = document, InstanceId = Guid.NewGuid() },
                host, out _));
        }

        /// <summary>
        /// Rhino handle 的组件段恒为 <see cref="TargetHandle.Absent"/>,选择器给出组件必然判死 ——
        /// 这正是 stamping 侧那个「Rhino 分支静默丢掉组件 id」的缺陷在请求侧的镜像。
        /// </summary>
        [Fact]
        public void RhinoHandleWithAComponentSelector_IsRejected()
        {
            var host = Guid.NewGuid();
            var document = Guid.NewGuid();

            Assert.False(TargetHandlePolicy.AgreesWith(
                Rhino(host, document),
                new SkillRunTargetSelector
                {
                    Kind = TargetKind.Rhino,
                    RhinoDocumentId = document,
                    InstanceId = Guid.NewGuid(),
                },
                host, out string mismatch));
            Assert.Contains("component", mismatch, StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>不一致一律判死,而不是挑一个 —— 挑一个就意味着另一个被无声忽略。</summary>
        [Fact]
        public void AnyDisagreeingSelector_IsRejectedRatherThanRanked() =>
            Gen.Select(Gen.Guid, Gen.Guid, Gen.Guid, Gen.Guid)
                .Sample(t =>
                {
                    (Guid host, Guid document, Guid otherHost, Guid otherDocument) = t;
                    if (host == otherHost || document == otherDocument) return;

                    var selector = new SkillRunTargetSelector
                    {
                        Kind = TargetKind.Rhino,
                        RhinoDocumentId = otherDocument,
                    };
                    Assert.False(TargetHandlePolicy.AgreesWith(Rhino(host, document), selector, otherHost, out string why));
                    Assert.NotEqual("", why);
                }, iter: 300);

        /// <summary>
        /// task 4.20:resume 回来的活体元数据必须仍是 handle 描述的那个目标。
        /// 它挡的不是截断碰撞本身（8hex 换不回 128 位身份，那是信息论的界），而是碰撞的**后果** ——
        /// 会话前缀截断 + 目标绑定被 LRU 淘汰时，宿主会恢复到另一条同前缀绑定指向的目标上去。
        /// </summary>
        [Fact]
        public void LiveTargetThatDriftedFromTheHandle_IsDetected()
        {
            var host = Guid.NewGuid();
            var document = Guid.NewGuid();
            var component = Guid.NewGuid();

            Assert.True(TargetHandlePolicy.MatchesLiveTarget(
                Rhino(host, document), new SkillRunTargetInfo { RhinoDocumentId = document }, out _));
            Assert.False(TargetHandlePolicy.MatchesLiveTarget(
                Rhino(host, document), new SkillRunTargetInfo { RhinoDocumentId = Guid.NewGuid() }, out string drifted));
            Assert.Contains("document", drifted, StringComparison.OrdinalIgnoreCase);

            Assert.True(TargetHandlePolicy.MatchesLiveTarget(
                Grasshopper(host, document, component),
                new SkillRunTargetInfo { DocumentId = document, InstanceId = component },
                out _));
            Assert.False(TargetHandlePolicy.MatchesLiveTarget(
                Grasshopper(host, document, component),
                new SkillRunTargetInfo { DocumentId = document, InstanceId = Guid.NewGuid() },
                out _));
        }

        /// <summary>
        /// 与 <see cref="TargetHandlePolicy.AgreesWith"/> 相反,空在这里**不是**"未指定":
        /// 宿主明确报告没有文档,而 handle 说有,那就是漂移。
        /// </summary>
        [Fact]
        public void LiveTargetComparison_TreatsAbsenceAsAValue()
        {
            var host = Guid.NewGuid();
            var document = Guid.NewGuid();

            Assert.False(TargetHandlePolicy.MatchesLiveTarget(
                Rhino(host, document), new SkillRunTargetInfo(), out _));
            Assert.True(TargetHandlePolicy.MatchesLiveTarget(
                Rhino(host, Guid.Empty), new SkillRunTargetInfo(), out _));
        }

        [Fact]
        public void ResumedSessionThatIsNotTheHandlesSession_IsDetected()
        {
            var full = new ControlSessionId("1234abcd11111111111111111111111f");
            TargetHandle handle = TargetHandle.Create(
                TargetKind.Rhino, Guid.NewGuid(), Guid.Empty, Guid.Empty, full);

            Assert.True(TargetHandlePolicy.MatchesLiveSession(handle, full, out _));
            Assert.False(TargetHandlePolicy.MatchesLiveSession(
                handle, new ControlSessionId("beef0000111111111111111111111111"), out _));
        }

        [Fact]
        public void HostMetadataOfTheWrongFamily_IsAProtocolViolation()
        {
            Assert.False(TargetHandlePolicy.DescribesKind(
                TargetKind.Rhino,
                new SkillRunTargetInfo { RhinoDocumentId = Guid.NewGuid(), InstanceId = Guid.NewGuid() },
                out _));
            Assert.False(TargetHandlePolicy.DescribesKind(
                TargetKind.Rhino,
                new SkillRunTargetInfo { RhinoDocumentId = Guid.NewGuid(), DocumentId = Guid.NewGuid() },
                out _));

            // GH 的元数据同时带宿主 Rhino 文档是正常的 —— 它就是那样回的。
            Assert.True(TargetHandlePolicy.DescribesKind(
                TargetKind.Grasshopper,
                new SkillRunTargetInfo
                {
                    RhinoDocumentId = Guid.NewGuid(),
                    DocumentId = Guid.NewGuid(),
                    InstanceId = Guid.NewGuid(),
                },
                out _));
        }

        /// <summary>
        /// 「有组件却没有文档」是 <see cref="TargetHandle.Create"/> 会抛的形状。判死才换得到稳定错误码,
        /// 而不是从 stamping 路径里飞出一个 ArgumentException。
        /// </summary>
        [Fact]
        public void GrasshopperComponentWithoutItsDocument_IsAProtocolViolation()
        {
            Assert.False(TargetHandlePolicy.DescribesKind(
                TargetKind.Grasshopper,
                new SkillRunTargetInfo { RhinoDocumentId = Guid.NewGuid(), InstanceId = Guid.NewGuid() },
                out _));

            Assert.Throws<ArgumentException>(() => TargetHandle.Create(
                TargetKind.Grasshopper, Guid.NewGuid(), Guid.Empty, Guid.NewGuid(), ControlSessionId.New()));
        }

        /// <summary>宿主元数据只要过了这一关,stamping 就一定拼得出 handle —— 工厂不会再抛。</summary>
        [Fact]
        public void MetadataThatPassesTheCheck_AlwaysStamps() =>
            Gen.Select(
                    Gen.OneOfConst(TargetKind.Rhino, TargetKind.Grasshopper),
                    Gen.OneOf(Gen.Guid, Gen.Const(Guid.Empty)),
                    Gen.OneOf(Gen.Guid, Gen.Const(Guid.Empty)),
                    Gen.OneOf(Gen.Guid, Gen.Const(Guid.Empty)))
                .Sample(t =>
                {
                    (TargetKind kind, Guid rhinoDocument, Guid document, Guid component) = t;
                    var target = new SkillRunTargetInfo
                    {
                        RhinoDocumentId = rhinoDocument,
                        DocumentId = document,
                        InstanceId = component,
                    };
                    if (!TargetHandlePolicy.DescribesKind(kind, target, out _)) return;

                    bool grasshopper = kind == TargetKind.Grasshopper;
                    TargetHandle handle = TargetHandle.Create(
                        kind,
                        Guid.NewGuid(),
                        grasshopper ? target.DocumentId : target.RhinoDocumentId,
                        grasshopper ? target.InstanceId : Guid.Empty,
                        ControlSessionId.New());
                    Assert.True(TargetHandle.TryParse(handle.Format(), out _));
                }, iter: 500);
    }
}
