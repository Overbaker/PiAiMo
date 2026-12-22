// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using CsCheck;
using Xunit;
using AiMo.Rhino.Pipeline;

namespace AiMo.Concurrency.Tests
{
    /// <summary>
    /// 建会话时"目标从哪来"的判定（任务 4.10–4.13 的纯核部分）。
    ///
    /// 先前 Rhino 侧根本不看请求里的选择器，一律捕获活动文档 —— 指名一份文档、改到另一份上，
    /// 且全程不报错。这里把那个判定单独钉住：**只要请求给了任何选择器，就绝不轮到活动文档。**
    ///
    /// 接线（把选择器从控制帧传下去、按判定去找文档）在 `AiMo.Rhino`，Linux 上编译不了，
    /// 由真机验收覆盖；但"会不会静默换文档"这个缺陷出在判定上，而判定在这里被真跑到。
    /// </summary>
    public class SessionTargetChoiceTests
    {
        /// <summary>PBT **P6 的判定侧**：给了 id 就按 id，无论名字是什么、活动文档是哪个。</summary>
        [Fact]
        public void AnyRequestedIdWins() =>
            (from id in Gen.Guid.Where(g => g != Guid.Empty)
             from name in Gen.OneOfConst("", "   ", "a.3dm", "另一份.3dm")
             select (id, name))
            .Sample(t =>
                Assert.Equal(
                    RhinoSessionTargetSource.RequestedId,
                    RhinoDocumentResolver.ChooseSessionTarget(t.id, t.name)),
                iter: 500);

        /// <summary>没有 id 但有名字时按名字，仍然轮不到活动文档。</summary>
        [Fact]
        public void ANameAloneStillBeatsTheActiveDocument() =>
            Gen.OneOfConst("a.3dm", "另一份.3dm", "x")
                .Sample(name =>
                    Assert.Equal(
                        RhinoSessionTargetSource.RequestedName,
                        RhinoDocumentResolver.ChooseSessionTarget(Guid.Empty, name)),
                    iter: 100);

        /// <summary>
        /// 只有**什么都没给**时才捕获活动文档。这条是那个唯一合法的活动文档入口 ——
        /// 用户手动发起会话时的意图就是"对我正看着的这份工作"。
        /// </summary>
        [Theory]
        [InlineData(null)]
        [InlineData("")]
        [InlineData("   ")]
        [InlineData("\t")]
        public void OnlyAnEmptyRequestFallsBackToTheActiveDocument(string name)
        {
            Assert.Equal(
                RhinoSessionTargetSource.FocusedDocument,
                RhinoDocumentResolver.ChooseSessionTarget(Guid.Empty, name));
        }

        /// <summary>
        /// 判定必须是纯函数：同样的输入永远给同样的答案。
        /// 一旦它开始受"当前活动文档是谁"影响，静默换文档就又回来了。
        /// </summary>
        [Fact]
        public void TheChoiceIsAFunctionOfTheRequestAlone() =>
            (from id in Gen.OneOf(Gen.Guid, Gen.Const(Guid.Empty))
             from name in Gen.OneOfConst("", "a.3dm", "  ")
             select (id, name))
            .Sample(t =>
                Assert.Equal(
                    RhinoDocumentResolver.ChooseSessionTarget(t.id, t.name),
                    RhinoDocumentResolver.ChooseSessionTarget(t.id, t.name)),
                iter: 300);
    }
}
