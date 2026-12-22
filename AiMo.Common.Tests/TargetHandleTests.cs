// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using CsCheck;
using Xunit;
using AiMo.Common;
using AiMo.Common.Session;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// target handle 的规范形式与严格解析(PBT **P5 round-trip**)。
    ///
    /// 这里盯的不是"能不能解析",而是**宽容解析不存在** —— 一个被悄悄修正过的 handle
    /// 会指向调用方并没有打算指的目标,而那一类错误在事后几乎无从追查。
    /// </summary>
    public class TargetHandleTests
    {
        static readonly Gen<TargetHandle> Handles =
            from kind in Gen.OneOfConst(TargetKind.Rhino, TargetKind.Grasshopper)
            from host in Gen.Guid
            from doc in Gen.OneOf(Gen.Guid, Gen.Const(Guid.Empty))
            from component in Gen.OneOf(Gen.Guid, Gen.Const(Guid.Empty))
            select TargetHandle.Create(
                kind,
                host,
                doc,
                // 组件只在 GH 且有文档时才合法。这里**不是**为了绕开工厂的校验,而是因为
                // 非法组合根本不该出现在"规范 handle"的生成域里 —— 它们由
                // <see cref="Create_RejectsShapesItsOwnParserWouldNotAccept"/> 单独盯。
                kind == TargetKind.Grasshopper && doc != Guid.Empty ? component : Guid.Empty,
                ControlSessionId.New());

        [Fact]
        public void CanonicalForm_RoundTrips() =>
            Handles.Sample(handle =>
            {
                string text = handle.Format();
                Assert.True(TargetHandle.TryParse(text, out TargetHandle back));
                Assert.Equal(handle, back);
                Assert.Equal(text, back.Format());
            }, iter: 500);

        [Fact]
        public void Format_MatchesTheDocumentedShape()
        {
            var handle = TargetHandle.Create(
                TargetKind.Grasshopper,
                new Guid("8f3c1a2b000000000000000000000000"),
                new Guid("91ce77a0000000000000000000000000"),
                new Guid("5b7f2c31000000000000000000000000"),
                new ControlSessionId("4d2e0b19000000000000000000000000"));

            Assert.Equal("aimo:gh/h=8f3c1a2b/d=91ce77a0/t=5b7f2c31/s=4d2e0b19", handle.Format());
        }

        [Fact]
        public void AbsentSegments_UseTheDash()
        {
            var handle = TargetHandle.Create(
                TargetKind.Rhino,
                new Guid("8f3c1a2b000000000000000000000000"),
                Guid.Empty,
                Guid.Empty,
                new ControlSessionId("4d2e0b19000000000000000000000000"));

            Assert.Equal("aimo:rhino/h=8f3c1a2b/d=-/t=-/s=4d2e0b19", handle.Format());
            Assert.False(handle.HasDocument);
            Assert.False(handle.HasComponent);
        }

        [Theory]
        [InlineData("")]
        [InlineData("aimo:rhino/h=8f3c1a2b/d=-/t=-")]                          // 缺 s 段
        [InlineData("aimo:rhino/h=8f3c1a2b/d=-/t=-/s=4d2e0b19/x=1")]           // 多一段
        [InlineData("aimo:rhino/d=-/h=8f3c1a2b/t=-/s=4d2e0b19")]               // 段序错
        [InlineData("aimo:RHINO/h=8f3c1a2b/d=-/t=-/s=4d2e0b19")]               // kind 大写
        [InlineData("aimo:rhino/h=8F3C1A2B/d=-/t=-/s=4d2e0b19")]               // hex 大写
        [InlineData("aimo:rhino/h=8f3c1a2/d=-/t=-/s=4d2e0b19")]                // 7 位
        [InlineData("aimo:rhino/h=8f3c1a2bb/d=-/t=-/s=4d2e0b19")]              // 9 位
        [InlineData("aimo:rhino/h=8f3c1g2b/d=-/t=-/s=4d2e0b19")]               // 非 hex
        [InlineData("aimo:rhino/h= 8f3c1a2b/d=-/t=-/s=4d2e0b19")]              // 空白
        [InlineData("aimo:sketchup/h=8f3c1a2b/d=-/t=-/s=4d2e0b19")]            // 未知 kind
        [InlineData("rhino/h=8f3c1a2b/d=-/t=-/s=4d2e0b19")]                    // 缺 scheme
        [InlineData("aimo:rhino/h=-/d=-/t=-/s=4d2e0b19")]                      // host 不可缺
        [InlineData("aimo:rhino/h=8f3c1a2b/d=-/t=-/s=-")]                      // session 不可缺
        [InlineData("aimo:gh/h=8f3c1a2b/d=-/t=5b7f2c31/s=4d2e0b19")]           // 无文档却有组件
        [InlineData("aimo:rhino/h=8f3c1a2b/d=91ce77a0/t=5b7f2c31/s=4d2e0b19")] // Rhino 不该有组件
        [InlineData("aimo:rhino/h=8f3c1a2b/h=8f3c1a2b/t=-/s=4d2e0b19")]        // 重复键顶替 d
        [InlineData("aimo:rhino/h=8f3c1a2b/d=/t=-/s=4d2e0b19")]                // 空值
        [InlineData("aimo:rhino/h=8f3c1a2b/d=-/t=-/s=4d2e0b19/")]              // 尾随分隔符
        [InlineData("/aimo:rhino/h=8f3c1a2b/d=-/t=-/s=4d2e0b19")]              // 前导分隔符
        public void NonCanonicalForms_AreRejected(string text)
        {
            Assert.False(TargetHandle.TryParse(text, out _));
            Assert.Throws<FormatException>(() => TargetHandle.Parse(text));
        }

        /// <summary>
        /// P5 的拒绝半边必须是**生成式**的:固定用例只能盖住我想到的那几类,
        /// 而一条被漏掉的宽容路径恰恰出在没想到的那类上。这里对规范串做随机突变,每一类都要求被拒。
        /// </summary>
        [Fact]
        public void RandomMutationsOfCanonicalForms_AreRejected() =>
            (from handle in Handles
             from mutation in Gen.Int[0, 6]
             from position in Gen.Int[0, 63]
             select (text: handle.Format(), mutation, position))
            .Sample(t =>
            {
                string mutated = Mutate(t.text, t.mutation, t.position);
                if (mutated == t.text) return;

                Assert.False(
                    TargetHandle.TryParse(mutated, out _),
                    $"accepted a mutated handle: '{mutated}' (from '{t.text}')");
            }, iter: 2000);

        static string Mutate(string text, int mutation, int position)
        {
            int at = text.Length == 0 ? 0 : position % text.Length;
            switch (mutation)
            {
                case 0: return text.Remove(at, 1);                                  // 删一个字符
                case 1: return text.Insert(at, "/");                                // 插入分隔符
                case 2: return text.Insert(at, " ");                                // 插入空白
                case 3: return text.Substring(0, at) + char.ToUpperInvariant(text[at]) + text.Substring(at + 1);
                case 4: return text.Insert(at, "0");                                // 让某段变长
                case 5: return text + "/x=00000000";                                // 多一段
                default: return text.Replace("aimo:", "AIMO:");                     // scheme 大写
            }
        }

        [Fact]
        public void ShortId_IsTheCanonicalHexPrefix_NotTheByteOrder()
        {
            // ToByteArray() 对前三个字段是小端序,于是"前 4 字节"与人在日志里读到的那 8 位并不一致。
            var id = new Guid("0123456789abcdef0123456789abcdef");
            Assert.Equal("01234567", ShortId.Of(id));
        }

        /// <summary>
        /// 工厂**不得**比解析器宽松。每一条都对应一个曾经能被造出来、却过不了自家 TryParse 的形状 ——
        /// 那种 handle 只会在下一跳解析处失败,离真正的原因已经很远。
        /// </summary>
        [Fact]
        public void Create_RejectsShapesItsOwnParserWouldNotAccept()
        {
            var session = ControlSessionId.New();
            var host = Guid.NewGuid();
            var doc = Guid.NewGuid();
            var component = Guid.NewGuid();

            Assert.Throws<ArgumentException>(() =>
                TargetHandle.Create(TargetKind.Rhino, Guid.Empty, doc, Guid.Empty, session));
            Assert.Throws<ArgumentException>(() =>
                TargetHandle.Create(TargetKind.Rhino, host, doc, Guid.Empty, default));

            // 会话 id 是不透明字符串,前 8 位不是 hex 时截出来的 handle 自家解析不了。
            Assert.Throws<ArgumentException>(() =>
                TargetHandle.Create(TargetKind.Rhino, host, doc, Guid.Empty, new ControlSessionId("ZZZZZZZZ")));
            Assert.Throws<ArgumentException>(() =>
                TargetHandle.Create(TargetKind.Rhino, host, doc, Guid.Empty, new ControlSessionId("abc")));

            // 组件属于画布:没有文档就没有组件,Rhino 目标也不该有组件。
            Assert.Throws<ArgumentException>(() =>
                TargetHandle.Create(TargetKind.Grasshopper, host, Guid.Empty, component, session));
            Assert.Throws<ArgumentException>(() =>
                TargetHandle.Create(TargetKind.Rhino, host, doc, component, session));

            // 未定义的 kind 会被 KindToken 静默当成 rhino 发出去,于是 Kind 在 round-trip 里悄悄变了。
            Assert.Throws<ArgumentOutOfRangeException>(() =>
                TargetHandle.Create((TargetKind)99, host, doc, Guid.Empty, session));
        }
    }
}
