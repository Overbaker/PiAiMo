// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using System.Text;
using AiMo.Common.Canvas;
using AiMo.Common.Transport;
using Xunit;

namespace AiMo.Common.Tests
{
    public class CanvasWireGraphTests
    {
        [Fact]
        public void DtoDefaultsAreNonNullAndFrozenStringValuesDoNotDrift()
        {
            var endpoint = new Endpoint();
            var wire = new Wire();
            var port = new PortInfo();
            var item = new WireObject();
            var result = new WireGraphResult();

            Assert.NotNull(endpoint.PortName);
            Assert.NotNull(wire.From);
            Assert.NotNull(wire.To);
            Assert.NotNull(port.Name);
            Assert.NotNull(port.NickName);
            Assert.NotNull(port.TypeName);
            Assert.Empty(port.Sources);
            Assert.NotNull(item.Name);
            Assert.NotNull(item.Kind);
            Assert.NotNull(item.Category);
            Assert.NotNull(item.SubCategory);
            Assert.Empty(item.Inputs);
            Assert.Empty(item.Outputs);
            Assert.NotNull(result.Source);
            Assert.Empty(result.Objects);
            Assert.Empty(result.Wires);
            Assert.Empty(result.UnavailableFields);

            Assert.Equal("LiveDocument", WireGraphSource.LiveDocument);
            Assert.Equal("ArchiveFile", WireGraphSource.ArchiveFile);
            Assert.Equal("Slider", WireObjectKind.Slider);
            Assert.Equal("Component", WireObjectKind.Component);
            Assert.Equal("Param", WireObjectKind.Param);
            Assert.Equal("Other", WireObjectKind.Other);
            Assert.Equal(2 * 1024 * 1024, WireGraphPayloadBudget.MaxBytes);
        }

        [Fact]
        public void UnavailableFieldVocabularyIsClosed()
        {
            string[] all =
            {
                UnavailableFieldPath.WireGraphObjectCategory,
                UnavailableFieldPath.WireGraphObjectSubCategory,
                UnavailableFieldPath.PurposeText,
                UnavailableFieldPath.Libraries,
                UnavailableFieldPath.UnitLibraryIds,
            };

            Assert.Equal(
                new[]
                {
                    "wireGraph.objects[].category",
                    "wireGraph.objects[].subCategory",
                    "purpose.text",
                    "libraries",
                    "units[].libraryIds",
                },
                all);
            UnavailableFieldPath.Validate(all);
            Assert.Throws<ArgumentException>(() =>
                UnavailableFieldPath.Validate(new[] { "wireGraph.objects[].newField" }));
        }

        [Fact]
        public void EndpointNormalizationUsesTheTopLevelOwnerOnlyWhenItIsDifferent()
        {
            Guid source = Guid.Parse("10000000-0000-0000-0000-000000000000");
            Guid owner = Guid.Parse("20000000-0000-0000-0000-000000000000");

            Assert.Equal(source, EndpointNormalizer.Normalize(source, "Out", null).ObjectId);
            Assert.Equal(source, EndpointNormalizer.Normalize(source, "Out", source).ObjectId);

            Endpoint normalized = EndpointNormalizer.Normalize(source, "Out", owner);
            Assert.Equal(owner, normalized.ObjectId);
            Assert.Equal("Out", normalized.PortName);
        }

        [Fact]
        public void WireBuilderEmitsOnlyFromInputSourcesAndDeduplicatesAConnection()
        {
            Guid from = Guid.Parse("10000000-0000-0000-0000-000000000000");
            Guid to = Guid.Parse("20000000-0000-0000-0000-000000000000");
            var source = new Endpoint { ObjectId = from, PortName = "Result" };

            Wire[] wires = WireBuilder.Build(new[]
            {
                new InputPortSources
                {
                    InputPort = new Endpoint { ObjectId = to, PortName = "Value" },
                    Sources = new[] { source, source },
                },
            });

            Wire wire = Assert.Single(wires);
            Assert.Equal(from, wire.From.ObjectId);
            Assert.Equal("Result", wire.From.PortName);
            Assert.Equal(to, wire.To.ObjectId);
            Assert.Equal("Value", wire.To.PortName);
        }

        [Fact]
        public void CanonicalOrderingUsesAllFrozenOrdinalKeys()
        {
            Guid first = Guid.Parse("10000000-0000-0000-0000-000000000000");
            Guid second = Guid.Parse("20000000-0000-0000-0000-000000000000");
            Guid third = Guid.Parse("30000000-0000-0000-0000-000000000000");
            var result = new WireGraphResult
            {
                Objects = new[]
                {
                    new WireObject { Id = third },
                    new WireObject { Id = first },
                    new WireObject { Id = second },
                },
                Wires = new[]
                {
                    MakeWire(second, "A", third, "A"),
                    MakeWire(first, "B", third, "A"),
                    MakeWire(first, "A", third, "B"),
                    MakeWire(first, "A", second, "B"),
                    MakeWire(first, "A", second, "A"),
                },
                UnavailableFields = new[]
                {
                    UnavailableFieldPath.PurposeText,
                    UnavailableFieldPath.Libraries,
                    UnavailableFieldPath.WireGraphObjectCategory,
                },
            };

            WireGraphOrdering.Apply(result);

            Assert.Equal(new[] { first, second, third }, result.Objects.Select(x => x.Id));
            Assert.Equal(
                new[]
                {
                    $"{first:D}|A|{second:D}|A",
                    $"{first:D}|A|{second:D}|B",
                    $"{first:D}|A|{third:D}|B",
                    $"{first:D}|B|{third:D}|A",
                    $"{second:D}|A|{third:D}|A",
                },
                result.Wires.Select(WireKey));
            Assert.Equal(
                new[]
                {
                    UnavailableFieldPath.Libraries,
                    UnavailableFieldPath.PurposeText,
                    UnavailableFieldPath.WireGraphObjectCategory,
                },
                result.UnavailableFields);
        }

        [Fact]
        public void PayloadUnderBudgetKeepsEverythingAndReportsExactTotals()
        {
            var result = new WireGraphResult
            {
                Source = WireGraphSource.LiveDocument,
                Objects = new[] { new WireObject { Id = Guid.NewGuid(), Name = "small" } },
            };

            WireGraphPayloadBudget.Clamp(result);

            Assert.False(result.Truncated);
            Assert.Equal(1, result.TotalObjectCount);
            Assert.Equal(0, result.TotalWireCount);
            Assert.Single(result.Objects);
            Assert.True(WireGraphPayloadBudget.MeasureUtf8Bytes(result) <= WireGraphPayloadBudget.MaxBytes);
        }

        [Fact]
        public void PayloadOverflowTrimsWiresBeforeObjectsAndNeverHidesTheOmission()
        {
            Guid from = Guid.Parse("10000000-0000-0000-0000-000000000000");
            Guid to = Guid.Parse("20000000-0000-0000-0000-000000000000");
            string large = new string('线', 450000);
            var result = new WireGraphResult
            {
                Source = WireGraphSource.LiveDocument,
                Objects = new[]
                {
                    new WireObject { Id = from, Name = large },
                    new WireObject { Id = to },
                },
                Wires = new[] { MakeWire(from, large, to, "In") },
            };

            Assert.True(WireGraphPayloadBudget.MeasureUtf8Bytes(result) > WireGraphPayloadBudget.MaxBytes);
            WireGraphPayloadBudget.Clamp(result);

            Assert.True(result.Truncated);
            Assert.Equal(2, result.TotalObjectCount);
            Assert.Equal(1, result.TotalWireCount);
            Assert.Equal(2, result.Objects.Length);
            Assert.Empty(result.Wires);
            Assert.True(Encoding.UTF8.GetByteCount(ControlJson.Serialize(result)) <= WireGraphPayloadBudget.MaxBytes);
        }

        /// <summary>
        /// 闭合性要在**没超预算**的路径上也成立。
        ///
        /// 这条替换掉原来那版「对象裁剪时清悬空线」——那版是**空转的**:走到对象裁剪时连线早已清空,
        /// `Assert.All` 遍历空集合必然通过,把 `RemoveDanglingWires` 整个删掉它照样绿。
        /// 真正会漏的是这条:结果本来就装得下,于是两条 early return 直接把输入自带的悬空线原样交出去。
        /// </summary>
        [Fact]
        public void AnUnderBudgetResultStillLosesItsDanglingWires()
        {
            Guid present = Guid.Parse("10000000-0000-0000-0000-000000000000");
            Guid absent = Guid.Parse("20000000-0000-0000-0000-000000000000");
            var result = new WireGraphResult
            {
                Objects = new[] { new WireObject { Id = present, Name = "kept" } },
                Wires = new[]
                {
                    MakeWire(present, "Out", absent, "In"),
                    MakeWire(present, "Out", present, "In"),
                },
            };

            WireGraphPayloadBudget.Clamp(result);

            Assert.False(result.Truncated);
            Wire kept = Assert.Single(result.Wires);
            Assert.Equal(present, kept.To.ObjectId);

            // 悬空线不计入总数:它不是"因预算被省略的连线",而是根本表达不出拓扑的输入。
            // 若把它算进 TotalWireCount,调用方会读成"有 2 条线,你拿到 1 条",那是另一种误导。
            Assert.Equal(1, result.TotalWireCount);
        }

        static Wire MakeWire(Guid fromId, string fromPort, Guid toId, string toPort)
        {
            return new Wire
            {
                From = new Endpoint { ObjectId = fromId, PortName = fromPort },
                To = new Endpoint { ObjectId = toId, PortName = toPort },
            };
        }

        static string WireKey(Wire wire)
        {
            return $"{wire.From.ObjectId:D}|{wire.From.PortName}|{wire.To.ObjectId:D}|{wire.To.PortName}";
        }
    }
}
