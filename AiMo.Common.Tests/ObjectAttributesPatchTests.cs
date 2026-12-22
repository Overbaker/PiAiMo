// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using AiMo.Common.Operations;
using CsCheck;
using Newtonsoft.Json.Linq;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// UserString 补丁的不变量。
    ///
    /// 这里同时钉住一件容易被忽略的事:<c>ObjectAttributesPatch</c> **永远是嵌套的**
    /// (宿主侧的 create / modify / update 三种参数 DTO 各自持有它),所以它的校验能不能生效,
    /// 取决于 <see cref="OperationBinding.Bind{T}"/> 会不会往下走。只测 patch 自己的
    /// <c>Validate()</c> 会漏掉真正的失效方式:校验写了,但没人调。
    /// </summary>
    public class ObjectAttributesPatchTests
    {
        sealed class ItemDto
        {
            public ObjectAttributesPatch? Attributes { get; set; }
        }

        sealed class BatchDto
        {
            public ItemDto[] Items { get; set; } = Array.Empty<ItemDto>();
        }

        static JObject BatchPayloadWith(JObject patch) => new JObject
        {
            ["Items"] = new JArray(
                new JObject { ["Attributes"] = null },
                new JObject { ["Attributes"] = patch }),
        };

        sealed class StampDto
        {
            public DateTimeOffset When { get; set; }
            public DateTime Day { get; set; }
            public Guid Id { get; set; }
            public int? Count { get; set; }
        }

        [Fact]
        public void ValueTypedFieldsAreLeavesNotGraphsToWalk()
        {
            // 这条不是"断言绑定结果",是断言**它能返回**。值类型若也被下钻,
            // `DateTime.Date` 的类型还是 `DateTime` —— 无限递归,而装箱让引用相等的环保护失效。
            // 结果是 StackOverflowException:不可捕获,测试进程直接消失,不是变红。
            var payload = JObject.Parse(
                "{\"When\":\"2026-08-08T05:00:00+00:00\",\"Day\":\"2026-08-08T00:00:00\","
                    + "\"Id\":\"6f1b7c5e-0000-4000-8000-000000000001\",\"Count\":3}");

            StampDto bound = OperationBinding.Bind<StampDto>(payload);

            Assert.Equal(3, bound.Count);
            Assert.Equal(2026, bound.When.Year);
        }

        // —— 校验面 ——

        [Fact]
        public void NestedPatchInsideAnArrayIsStillValidated()
        {
            // 这是真实形状:modify_objects 的 Items[].Attributes。根 DTO 自己没有任何校验,
            // 若绑定只看根,这条补丁就一路走到宿主 API 才炸 —— 那时报告里写的是「操作执行失败」。
            JObject bad = new JObject
            {
                ["SetUserStrings"] = new JObject { ["k"] = "v" },
                ["DeleteUserStrings"] = new JArray("k"),
            };

            var error = Assert.Throws<OperationBindingException>(
                () => OperationBinding.Bind<BatchDto>(BatchPayloadWith(bad)));

            Assert.Contains("k", error.Message, StringComparison.Ordinal);
        }

        [Fact]
        public void NullValueIsRejectedAndPointsAtTheDeleteField()
        {
            JObject bad = new JObject { ["SetUserStrings"] = new JObject { ["k"] = null } };

            var error = Assert.Throws<OperationBindingException>(
                () => OperationBinding.Bind<BatchDto>(BatchPayloadWith(bad)));

            Assert.Contains("DeleteUserStrings", error.Message, StringComparison.Ordinal);
        }

        [Theory]
        [InlineData("")]
        [InlineData(" ")]
        [InlineData("\t")]
        public void BlankKeysAreRejected(string key)
        {
            var patch = new ObjectAttributesPatch
            {
                SetUserStrings = new Dictionary<string, string> { [key] = "v" },
            };

            Assert.Throws<ArgumentException>(() => patch.Validate());
            Assert.Throws<ArgumentException>(
                () => new ObjectAttributesPatch { DeleteUserStrings = new[] { key } }.Validate());
        }

        /// <summary>
        /// 空值当场拒绝,**因为宿主存不下它**。2026-08-08 真机实测:Rhino 的
        /// `SetUserString(key, "")` 之后 `GetUserString` 回 null、`UserStringCount` 为 0 ——
        /// 接受它就等于报了成功却什么也没写。官方文档只说 null 会删键,空串是未文档化行为。
        /// 单个空格能存,所以特殊的只有空串。
        /// </summary>
        [Fact]
        public void EmptyValueIsRejectedBecauseTheHostCannotStoreIt()
        {
            var patch = new ObjectAttributesPatch
            {
                SetUserStrings = new Dictionary<string, string> { ["note"] = "" },
            };

            var error = Assert.Throws<ArgumentException>(() => patch.Validate());
            Assert.Contains("DeleteUserStrings", error.Message, StringComparison.Ordinal);
        }

        [Fact]
        public void WhitespaceValueIsAccepted()
        {
            var target = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var patch = new ObjectAttributesPatch
            {
                SetUserStrings = new Dictionary<string, string> { ["note"] = " " },
            };
            patch.Validate();

            Assert.True(patch.ApplyUserStrings(target));
            Assert.Equal(" ", target["note"]);
        }

        /// <summary>
        /// 宿主的 UserString 键大小写不敏感(真机实测:先写 `KeyCase` 再写 `keycase`,
        /// 键集仍是 `['KeyCase']`、计数仍是 1)。所以只差大小写的冲突必须在绑定期就挡掉,
        /// 否则结果取决于字典遍历顺序 —— 不可复现。
        /// </summary>
        [Fact]
        public void SetAndDeleteThatDifferOnlyByCaseIsRejected()
        {
            var patch = new ObjectAttributesPatch
            {
                SetUserStrings = new Dictionary<string, string> { ["Foo"] = "v" },
                DeleteUserStrings = new[] { "foo" },
            };

            Assert.Throws<ArgumentException>(() => patch.Validate());
        }

        [Fact]
        public void CaseVariantKeysWithinOneSetAreRejected()
        {
            var patch = new ObjectAttributesPatch
            {
                SetUserStrings = new Dictionary<string, string>(StringComparer.Ordinal)
                {
                    ["Tag"] = "a",
                    ["tag"] = "b",
                },
            };

            var error = Assert.Throws<ArgumentException>(() => patch.Validate());
            Assert.Contains("differ only by case", error.Message, StringComparison.Ordinal);
        }

        [Fact]
        public void NullFieldsMeanNoChange()
        {
            var target = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) { ["a"] = "1" };

            Assert.False(new ObjectAttributesPatch().ApplyUserStrings(target));
            Assert.Equal("1", target["a"]);
        }

        // —— 应用面 ——

        [Fact]
        public void DeletingAMissingKeyIsANoOp()
        {
            var target = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var patch = new ObjectAttributesPatch { DeleteUserStrings = new[] { "absent" } };
            patch.Validate();

            Assert.False(patch.ApplyUserStrings(target));
            Assert.Empty(target);
        }

        [Fact]
        public void RewritingTheSameValueIsNotAChange()
        {
            // 咽喉点拿这个返回值决定要不要推进世代。把「写了同样的值」算成变更,
            // 会让每次无意义的重写都作废调用方手里的世代。
            var target = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) { ["a"] = "1" };
            var patch = new ObjectAttributesPatch
            {
                SetUserStrings = new Dictionary<string, string> { ["a"] = "1" },
            };

            Assert.False(patch.ApplyUserStrings(target));
        }

        // —— PBT ——

        static readonly Gen<string> Keys =
            Gen.OneOfConst("a", "b", "tag", "端口", "ä", "😀", "with space");

        static readonly Gen<string> Values = Gen.OneOfConst("1", "x", "端口", "  ");

        /// <summary>合法补丁:两个集合不相交、键非空白、值非 null。</summary>
        static readonly Gen<ObjectAttributesPatch> ValidPatches =
            Gen.Select(Gen.Select(Keys, Values).Array[0, 5], Keys.Array[0, 5])
                .Select(pair =>
                {
                    Dictionary<string, string> set = pair.Item1
                        .GroupBy(p => p.Item1, StringComparer.OrdinalIgnoreCase)
                        .ToDictionary(g => g.Key, g => g.Last().Item2, StringComparer.OrdinalIgnoreCase);
                    string[] delete = pair.Item2
                        .Where(k => !set.ContainsKey(k))
                        .Distinct(StringComparer.OrdinalIgnoreCase)
                        .ToArray();
                    return new ObjectAttributesPatch
                    {
                        SetUserStrings = set.Count > 0 ? set : null,
                        DeleteUserStrings = delete.Length > 0 ? delete : null,
                    };
                });

        static readonly Gen<Dictionary<string, string>> Targets =
            Gen.Select(Keys, Values).Array[0, 6].Select(pairs => pairs
                .GroupBy(p => p.Item1, StringComparer.OrdinalIgnoreCase)
                .ToDictionary(g => g.Key, g => g.Last().Item2, StringComparer.OrdinalIgnoreCase));

        /// <summary>P2 `UserStringPatchIsIdempotent`:apply 一次与两次的最终键值集相同。</summary>
        [Fact]
        public void PatchIsIdempotent()
        {
            Gen.Select(Targets, ValidPatches).Sample(pair =>
            {
                var once = new Dictionary<string, string>(pair.Item1, StringComparer.OrdinalIgnoreCase);
                pair.Item2.ApplyUserStrings(once);

                var twice = new Dictionary<string, string>(pair.Item1, StringComparer.OrdinalIgnoreCase);
                pair.Item2.ApplyUserStrings(twice);
                bool secondChanged = pair.Item2.ApplyUserStrings(twice);

                // 第二次不但结果相同,而且**不该报告为变更** —— 否则世代会被无意义地推进。
                return !secondChanged
                    && once.Count == twice.Count
                    && once.All(e => twice.TryGetValue(e.Key, out string? v)
                        && string.Equals(v, e.Value, StringComparison.Ordinal));
            });
        }

        /// <summary>合法补丁恒不抛 —— 证伪的是「校验把该放行的也拦了」。</summary>
        [Fact]
        public void ValidPatchesNeverThrow()
        {
            ValidPatches.Sample(patch =>
            {
                patch.Validate();
                return true;
            });
        }

        /// <summary>P3 `SetDeleteDisjointOrReject`:键集相交必抛,不挑顺序。</summary>
        [Fact]
        public void OverlappingSetAndDeleteAlwaysThrows()
        {
            Gen.Select(ValidPatches, Keys).Sample(pair =>
            {
                ObjectAttributesPatch patch = pair.Item1;
                string collide = pair.Item2;

                var set = new Dictionary<string, string>(
                    patch.SetUserStrings ?? new Dictionary<string, string>(), StringComparer.OrdinalIgnoreCase)
                {
                    [collide] = "v",
                };
                var overlapping = new ObjectAttributesPatch
                {
                    SetUserStrings = set,
                    DeleteUserStrings = (patch.DeleteUserStrings ?? Array.Empty<string>())
                        .Concat(new[] { collide })
                        .ToArray(),
                };

                Assert.Throws<ArgumentException>(() => overlapping.Validate());
                return true;
            });
        }
    }
}
