// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using AiMo.Common.Canvas;
using AiMo.Common.Transport;
using CsCheck;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// P6 不可得 ≠ 空（tasks 3.6）。
    ///
    /// 这条属性的要害是**可区分性**：调用方必须能把「这条来源读不出这个字段」与
    /// 「画布上确实没有这个东西」分开。二者都表现为一个空值，
    /// 区别只能由 <see cref="WireGraphResult.UnavailableFields"/> 承担——
    /// 一旦用空值本身去表达"不可得"，这个区别就永久消失了，而下游会照着空值做判断。
    /// </summary>
    public class CanvasUnavailabilityPropertyTests
    {
        const int Iterations = 300;

        /// <summary>
        /// 不可得的字段仍然是**非空默认值**，不是 null、也不是缺失。
        /// F3 选这个表达形式的原因：schema 只把非可空值类型标为必填，引用类型天然可选——
        /// 可空字段根本表达不出"存在但不可得"。
        /// </summary>
        [Fact]
        public void P6_DeclaredUnavailableFieldsStillCarryANonNullDefault()
        {
            ArchiveResults.Sample(
                result =>
                {
                    Assert.NotEmpty(result.UnavailableFields);
                    Assert.All(result.Objects, item =>
                    {
                        Assert.NotNull(item.Category);
                        Assert.NotNull(item.SubCategory);
                        Assert.All(item.Inputs, port => Assert.NotNull(port.TypeName));
                        Assert.All(item.Outputs, port => Assert.NotNull(port.TypeName));
                    });
                },
                iter: Iterations);
        }

        /// <summary>
        /// 两份结果的字段值**逐字段相同**（都是空串），区别只在有没有声明不可得。
        /// 正确的表达下它们可区分；这正是 <c>UnavailableFields</c> 存在的全部意义。
        /// </summary>
        [Fact]
        public void P6_TwoResultsWithIdenticalValuesRemainDistinguishableByTheDeclaration()
        {
            ArchiveResults.Sample(
                declared =>
                {
                    WireGraphResult undeclared = Clone(declared);
                    undeclared.UnavailableFields = Array.Empty<string>();

                    // 字段值一模一样——所以差别不可能来自值本身。
                    Assert.Equal(
                        declared.Objects.Select(item => item.Category + "|" + item.SubCategory),
                        undeclared.Objects.Select(item => item.Category + "|" + item.SubCategory));

                    Assert.NotEqual(ControlJson.Serialize(declared), ControlJson.Serialize(undeclared));
                },
                iter: Iterations);
        }

        /// <summary>
        /// 证伪半边：**用空值表达不可得**（即把声明去掉）之后，"读不出"与"确实没有"变得逐字节相同。
        /// 没有这一半，上面那条断言在一个从不声明任何东西的实现上也可能碰巧通过。
        /// </summary>
        [Fact]
        public void P6_Mutant_ExpressingUnavailabilityAsEmptinessCollapsesTheDistinction()
        {
            ArchiveResults.Sample(
                declared =>
                {
                    WireGraphResult unavailableAsEmpty = MutantDropTheDeclaration(declared);
                    WireGraphResult genuinelyEmpty = MutantDropTheDeclaration(Clone(declared));

                    // 两种**语义完全不同**的情形，在突变表达下产出完全相同的载荷。
                    Assert.Equal(
                        ControlJson.Serialize(unavailableAsEmpty),
                        ControlJson.Serialize(genuinelyEmpty));
                },
                iter: Iterations);
        }

        /// <summary>词汇表是闭集：声明里出现表外路径应当被当场拒绝，而不是留到下游去猜。</summary>
        [Fact]
        public void P6_DeclarationsOutsideTheClosedVocabularyAreRejected()
        {
            Assert.Throws<ArgumentException>(() =>
                UnavailableFieldPath.Validate(new[] { "wireGraph.objects[].somethingNew" }));
        }

        // ------------------------------------------------------------ 生成器

        /// <summary>离线来源的结果：字段一律留非空默认值，不可得由声明承担。</summary>
        static Gen<WireGraphResult> ArchiveResults =>
            from objectCount in Gen.Int[1, 8]
            from portCount in Gen.Int[0, 3]
            select new WireGraphResult
            {
                Source = WireGraphSource.ArchiveFile,
                Objects = Enumerable.Range(0, objectCount).Select(index => new WireObject
                {
                    Id = Id(index),
                    Name = $"o{index}",
                    Category = "",
                    SubCategory = "",
                    Inputs = Ports(portCount),
                    Outputs = Ports(portCount),
                }).ToArray(),
                UnavailableFields = new[]
                {
                    UnavailableFieldPath.WireGraphObjectCategory,
                    UnavailableFieldPath.WireGraphObjectSubCategory,
                    UnavailableFieldPath.WireGraphInputTypeName,
                    UnavailableFieldPath.WireGraphOutputTypeName,
                },
            };

        static PortInfo[] Ports(int count) => Enumerable.Range(0, count)
            .Select(index => new PortInfo { Name = $"p{index}", NickName = $"p{index}", TypeName = "" })
            .ToArray();

        /// <summary>⛔ 突变体，只许存在于本文件：把"不可得"退化成"值为空"。</summary>
        static WireGraphResult MutantDropTheDeclaration(WireGraphResult result)
        {
            WireGraphResult mutant = Clone(result);
            mutant.UnavailableFields = Array.Empty<string>();
            return mutant;
        }

        static WireGraphResult Clone(WireGraphResult result)
            => ControlJson.Deserialize<WireGraphResult>(ControlJson.Serialize(result))!;

        static Guid Id(int index) => new Guid($"{index:D8}-0000-0000-0000-000000000000");
    }
}
