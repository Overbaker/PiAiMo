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
    /// map 形 DTO 的 schema 与绑定必须说同一件事。
    ///
    /// 这里挡的是一个**具体的**缺陷:<c>Describe</c> 的 IEnumerable 分支会先于任何字典判断命中,
    /// 于是 <c>Dictionary&lt;string,string&gt;</c> 被公布成「字符串的数组」,而绑定器(Newtonsoft)
    /// 一直按 object-map 收。照 <c>describe_capabilities</c> 发数组过来的调用方会被绑定期拒掉,
    /// 而它手里那份 schema 说它是对的。
    /// </summary>
    public class OperationSchemaMapTests
    {
        sealed class MapDto
        {
            public Dictionary<string, string> Tags { get; set; } = new Dictionary<string, string>();
        }

        sealed class ReadOnlyMapDto
        {
            public IReadOnlyDictionary<string, string> Tags { get; set; } =
                new Dictionary<string, string>();
        }

        sealed class Leaf
        {
            public string Note { get; set; } = "";
            public int Count { get; set; }
        }

        sealed class MapOfDtoDto
        {
            public Dictionary<string, Leaf> Parts { get; set; } = new Dictionary<string, Leaf>();
        }

        sealed class BadKeyDto
        {
            public Dictionary<int, string> Lookup { get; set; } = new Dictionary<int, string>();
        }

        /// <summary>
        /// 同时实现两个字典接口、且值类型**不同**。真实 DTO 不会长这样,但它是唯一能验证
        /// 「取哪个接口是确定的」的形状 —— <c>GetInterfaces()</c> 的顺序运行时不保证。
        /// </summary>
        abstract class TwoFacedMap : IDictionary<string, int>, IReadOnlyDictionary<string, bool>
        {
            public abstract int this[string key] { get; set; }
            bool IReadOnlyDictionary<string, bool>.this[string key] => throw new NotSupportedException();
            public abstract ICollection<string> Keys { get; }
            public abstract ICollection<int> Values { get; }
            IEnumerable<string> IReadOnlyDictionary<string, bool>.Keys => Keys;
            IEnumerable<bool> IReadOnlyDictionary<string, bool>.Values => throw new NotSupportedException();
            public abstract int Count { get; }
            public abstract bool IsReadOnly { get; }
            public abstract void Add(string key, int value);
            public abstract void Add(KeyValuePair<string, int> item);
            public abstract void Clear();
            public abstract bool Contains(KeyValuePair<string, int> item);
            public abstract bool ContainsKey(string key);
            public abstract void CopyTo(KeyValuePair<string, int>[] array, int arrayIndex);
            public abstract bool Remove(string key);
            public abstract bool Remove(KeyValuePair<string, int> item);
            public abstract bool TryGetValue(string key, out int value);
            bool IReadOnlyDictionary<string, bool>.TryGetValue(string key, out bool value) =>
                throw new NotSupportedException();
            public abstract IEnumerator<KeyValuePair<string, int>> GetEnumerator();
            IEnumerator<KeyValuePair<string, bool>>
                IEnumerable<KeyValuePair<string, bool>>.GetEnumerator() => throw new NotSupportedException();
            System.Collections.IEnumerator System.Collections.IEnumerable.GetEnumerator() => GetEnumerator();
        }

        sealed class TwoFacedDto
        {
            public TwoFacedMap Map { get; set; } = null!;
        }

        /// <summary>字典类型本身参与递归:它既是外层,又是自己的值类型。</summary>
        sealed class SelfMap : Dictionary<string, SelfMap>
        {
        }

        sealed class SelfMapDto
        {
            public SelfMap Tree { get; set; } = new SelfMap();
        }

        static JObject PropertySchema<T>(string name) =>
            (JObject)JObject.Parse(OperationSchema.Generate(typeof(T)))["properties"]![name]!;

        [Fact]
        public void MapIsDescribedAsObjectNotArray()
        {
            JObject schema = PropertySchema<MapDto>("Tags");

            Assert.Equal("object", schema["type"]!.Value<string>());
            Assert.Equal("string", schema["additionalProperties"]!["type"]!.Value<string>());
        }

        [Fact]
        public void ReadOnlyMapIsDescribedAsObjectToo()
        {
            // IReadOnlyDictionary 不实现 IDictionary<,>。漏认它就会落回 IEnumerable 分支,
            // 也就是把同一个缺陷重新长回来。
            JObject schema = PropertySchema<ReadOnlyMapDto>("Tags");

            Assert.Equal("object", schema["type"]!.Value<string>());
            Assert.Equal("string", schema["additionalProperties"]!["type"]!.Value<string>());
        }

        [Fact]
        public void MapValueSchemaRecursesIntoDtos()
        {
            JObject value = (JObject)PropertySchema<MapOfDtoDto>("Parts")["additionalProperties"]!;

            Assert.Equal("object", value["type"]!.Value<string>());
            Assert.Equal("string", value["properties"]!["Note"]!["type"]!.Value<string>());
            Assert.Equal("integer", value["properties"]!["Count"]!["type"]!.Value<string>());
            // 值 DTO 内部仍然走恒 false 那条规则 —— 例外只开给 map 本身。
            Assert.False(value["additionalProperties"]!.Value<bool>());
        }

        [Fact]
        public void NonStringKeyThrowsAndNamesTheProperty()
        {
            var error = Assert.Throws<NotSupportedException>(
                () => OperationSchema.Generate(typeof(BadKeyDto)));

            Assert.Contains("BadKeyDto.Lookup", error.Message, StringComparison.Ordinal);
            Assert.Contains("Int32", error.Message, StringComparison.Ordinal);
        }

        [Fact]
        public void TwoDictionaryInterfacesResolveDeterministically()
        {
            // 断言的不是"必须选 IDictionary",而是**每次都选同一个**。schema 要进 CatalogHash,
            // 取值随 GetInterfaces() 的运行时顺序摇摆,哈希就跟着摇摆。
            JObject first = PropertySchema<TwoFacedDto>("Map");

            Assert.Equal("integer", first["additionalProperties"]!["type"]!.Value<string>());
            for (int i = 0; i < 20; i++)
            {
                Assert.Equal(first.ToString(), PropertySchema<TwoFacedDto>("Map").ToString());
            }
        }

        [Fact]
        public void SelfReferencingMapTerminates()
        {
            // 这条不是"断言某个形状",是断言**它能返回**。字典分支若不过递归哨兵,这里是
            // StackOverflowException —— 而它在 .NET 上不可捕获,测试进程会直接消失,不是变红。
            JObject schema = PropertySchema<SelfMapDto>("Tree");

            Assert.Equal("object", schema["type"]!.Value<string>());
            // 递归落点退化为无约束对象,与既有递归 DTO 的处理一致。
            JObject inner = (JObject)schema["additionalProperties"]!;
            Assert.Equal("object", inner["type"]!.Value<string>());
            Assert.Null(inner["additionalProperties"]);
        }

        [Fact]
        public void RootTypeCanItselfBeAMap()
        {
            // `Register<TParameters, TResult>` 只要求 `class, new()`,而 `Dictionary<string,V>` 两条都满足 ——
            // 所以根节点就是 map 是受理面内的合法形状,不能只覆盖"DTO 的某个属性是 map"。
            JObject schema = JObject.Parse(OperationSchema.Generate(typeof(Dictionary<string, Leaf>)));

            Assert.Equal("object", schema["type"]!.Value<string>());
            Assert.Equal("object", schema["additionalProperties"]!["type"]!.Value<string>());
            Assert.Equal("string", schema["additionalProperties"]!["properties"]!["Note"]!["type"]!.Value<string>());
        }

        [Fact]
        public void RootMapWithNonStringKeyAlsoThrows()
        {
            // 根节点没有"哪个属性"可报,消息只剩键类型 —— 这是可接受的下界,但得钉住它仍然**抛**。
            var error = Assert.Throws<NotSupportedException>(
                () => OperationSchema.Generate(typeof(Dictionary<int, string>)));

            Assert.Contains("Int32", error.Message, StringComparison.Ordinal);
        }

        // —— PBT ——

        static readonly Gen<string> Keys =
            Gen.OneOfConst("", "a", "A", "tag", "端口", "ä", "😀", "with space", "a.b");

        static readonly Gen<string> Values =
            Gen.OneOfConst("", "1", "exterior", "端口", "😀", "  ");

        static readonly Gen<Dictionary<string, string>> Maps =
            Gen.Select(Keys, Values).Array[0, 8].Select(pairs => pairs
                .GroupBy(p => p.Item1, StringComparer.Ordinal)
                .ToDictionary(g => g.Key, g => g.Last().Item2, StringComparer.Ordinal));

        /// <summary>
        /// P1 `MapSchemaMatchesBinding`:schema 公布 object-map,绑定器就必须按 object-map 收,
        /// 且值一个不漏地原样绑进来。
        /// </summary>
        [Fact]
        public void MapPayloadBindsAsPublished()
        {
            Maps.Sample(map =>
            {
                var payload = new JObject { ["Tags"] = JObject.FromObject(map) };

                MapDto bound = OperationBinding.Bind<MapDto>(payload);

                return bound.Tags.Count == map.Count
                    && map.All(entry => bound.Tags.TryGetValue(entry.Key, out string? v)
                        && string.Equals(v, entry.Value, StringComparison.Ordinal));
            });
        }

        /// <summary>
        /// 反向:数组形 payload 必须被绑定期拒。这条正是旧 schema 会把调用方引向的形状 ——
        /// 它一旦"通过",就说明 schema 与受理面已经分家。
        /// </summary>
        [Fact]
        public void ArrayShapedPayloadIsRejected()
        {
            var payload = new JObject { ["Tags"] = new JArray("a", "b") };

            Assert.Throws<OperationBindingException>(() => OperationBinding.Bind<MapDto>(payload));
        }
    }
}
