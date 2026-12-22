// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using CsCheck;
using Xunit;
using AiMo.Common.Grasshopper;

namespace AiMo.Common.Tests
{
    /// <summary>GhScriptPackage(取代 GHScriptIO)的 JSON 往返保真,天然安全承载多行脚本段。</summary>
    public class GhScriptPackageRoundtripTests
    {
        [Fact]
        public void Package_TextRoundtrips() =>
            Generators.Packages.Sample(pkg =>
            {
                string text = GhScriptPackageIO.ToText(pkg);
                Assert.True(GhScriptPackageIO.TryParse(text, out GhScriptPackage back));
                Assert.Equal(text, GhScriptPackageIO.ToText(back));
                Assert.Equal(pkg.Parameters.Length, back.Parameters.Length);
                Assert.Equal(pkg.HasPublicCustomizedClasses, back.HasPublicCustomizedClasses);
                Assert.Equal(pkg.DisplayLabel, back.DisplayLabel);
            }, iter: 300);

        [Fact]
        public void MultilineScriptSegments_SurviveRoundtrip()
        {
            var pkg = new GhScriptPackage
            {
                Mains = new[] { "var x = 1;\nvar y = 2;\nPrint(x + y);" },
                Classes = new[] { "class Foo\n{\n    public int Bar;\n}" },
            };
            Assert.True(GhScriptPackageIO.TryParse(GhScriptPackageIO.ToText(pkg), out GhScriptPackage back));
            Assert.Equal(pkg.Mains, back.Mains);
            Assert.Equal(pkg.Classes, back.Classes);
        }

        [Fact]
        public void Garbage_IsRejected()
        {
            Assert.False(GhScriptPackageIO.TryParse("", out _));
            Assert.False(GhScriptPackageIO.TryParse("not json", out _));
            Assert.False(GhScriptPackageIO.TryParse("{ bad", out _));
        }

        /// <summary>
        /// null 形状必须在解析边界就拒绝:被取代的 section 行格式 + 值类型参数表达不出 null,
        /// 换成 JSON 后才可能出现;放过去就会在 ParamAnalyzer 等消费端解引用时才炸。
        /// </summary>
        [Theory]
        [InlineData(@"{""Usings"":null}")]
        [InlineData(@"{""Mains"":null}")]
        [InlineData(@"{""Functions"":null}")]
        [InlineData(@"{""Classes"":null}")]
        [InlineData(@"{""ExternalReferences"":null}")]
        [InlineData(@"{""Parameters"":null}")]
        [InlineData(@"{""DisplayLabel"":null}")]
        [InlineData(@"{""Usings"":[null]}")]
        [InlineData(@"{""Mains"":[""ok"",null]}")]
        [InlineData(@"{""Parameters"":[null]}")]
        [InlineData(@"{""Parameters"":[{""Index"":0,""MethodName"":null,""ParamName"":""a"",""TypeName"":""int""}]}")]
        [InlineData(@"{""Parameters"":[{""Index"":0,""MethodName"":""Get"",""ParamName"":null,""TypeName"":""int""}]}")]
        [InlineData(@"{""Parameters"":[{""Index"":0,""MethodName"":""Get"",""ParamName"":""a"",""TypeName"":null}]}")]
        public void NullShapes_AreRejected(string json)
        {
            Assert.False(GhScriptPackageIO.TryParse(json, out _));
        }

        [Fact]
        public void OmittedMembers_KeepEmptyDefaults()
        {
            // 省略字段与显式 null 不同:省略走默认空数组,是合法的最小包。
            Assert.True(GhScriptPackageIO.TryParse("{}", out GhScriptPackage package));
            Assert.Empty(package.Usings);
            Assert.Empty(package.Parameters);
            Assert.Equal("", package.DisplayLabel);
        }
    }
}
