// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using AiMo.Common.Operations;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 能力汇总(task 12.7 / 11.2)。
    ///
    /// 两条 lane 各有一份目录,而 <c>describe_capabilities</c> 只有一条 —— 它必须描述**全部已加载的**目录,
    /// 否则 GH lane 的 27 条在运行期无从被发现(实测过:在 GH 会话上调它得到 OperationNotFound)。
    ///
    /// 注册表是进程内静态的,所以每个用例自己登记、自己撤销,互不干扰。
    /// </summary>
    [Collection(CapabilityRegistryCollection.Name)]
    public class CapabilityRegistryTests : IDisposable
    {
        sealed class Ctx
        {
        }

        sealed class Params
        {
            public string Name { get; set; } = "";
        }

        sealed class Result
        {
            public string Echo { get; set; } = "";
        }

        readonly string[] keys = { "test-rhino", "test-gh", "test-third" };

        public void Dispose()
        {
            foreach (string key in keys) CapabilityRegistry.Unregister(key);
        }

        static OperationCatalog<Ctx> Catalog(TargetScopeSelector scope, params string[] names)
        {
            var catalog = new OperationCatalog<Ctx>();
            foreach (string name in names)
            {
                catalog.Register<Params, Result>(name, "1.0.0", scope, OperationMutability.ReadOnly,
                    (ctx, p) => new Result());
            }
            return catalog;
        }

        [Fact]
        public void TheUnion_ContainsEveryRegisteredProvider()
        {
            CapabilityRegistry.Register("test-rhino", Catalog(TargetScopeSelector.RhinoDocument, "create_object", "get_objects").Describe);
            CapabilityRegistry.Register("test-gh", Catalog(TargetScopeSelector.GhDocument, "gh_add_component").Describe);

            string[] names = CapabilityRegistry.DescribeAll().Operations.Select(d => d.Name).ToArray();

            Assert.Contains("create_object", names);
            Assert.Contains("gh_add_component", names);
        }

        /// <summary>
        /// **未加载的插件不得出现在清单里**(11.2 原文)。没登记就是没加载 ——
        /// 于是调用方看到的永远是「此刻真能调到的」,而不是「理论上存在的」。
        /// </summary>
        [Fact]
        public void AnUnregisteredProvider_NeverAppears()
        {
            CapabilityRegistry.Register("test-rhino", Catalog(TargetScopeSelector.RhinoDocument, "create_object").Describe);
            CapabilityRegistry.Register("test-gh", Catalog(TargetScopeSelector.GhDocument, "gh_add_component").Describe);
            Assert.Contains(CapabilityRegistry.DescribeAll().Operations, d => d.Name == "gh_add_component");

            CapabilityRegistry.Unregister("test-gh");

            Assert.DoesNotContain(CapabilityRegistry.DescribeAll().Operations, d => d.Name == "gh_add_component");
        }

        /// <summary>目录是活体的:登记的是 provider 而不是快照,所以之后新增的注册也会出现。</summary>
        [Fact]
        public void TheUnion_TracksLiveRegistrations()
        {
            var catalog = Catalog(TargetScopeSelector.RhinoDocument, "create_object");
            CapabilityRegistry.Register("test-rhino", catalog.Describe);
            Assert.Single(CapabilityRegistry.DescribeAll().Operations.Where(d => d.Name == "create_object"));

            catalog.Register<Params, Result>("delete_object", "1.0.0",
                TargetScopeSelector.RhinoDocument, OperationMutability.Mutating, (ctx, p) => new Result());

            Assert.Contains(CapabilityRegistry.DescribeAll().Operations, d => d.Name == "delete_object");
        }

        [Fact]
        public void TheUnion_IsOrderedAndDeduplicated()
        {
            // 同一条操作被两个 provider 登记(同 schema)只算一条 —— 调用方看到的是能调的集合,不是登记次数。
            CapabilityRegistry.Register("test-rhino", Catalog(TargetScopeSelector.RhinoDocument, "shared", "b_op").Describe);
            CapabilityRegistry.Register("test-gh", Catalog(TargetScopeSelector.RhinoDocument, "shared", "a_op").Describe);

            OperationDescriptor[] all = CapabilityRegistry.DescribeAll().Operations;

            Assert.Equal(3, all.Length);
            Assert.Equal(
                all.Select(d => d.Name).OrderBy(x => x, StringComparer.Ordinal).ToArray(),
                all.Select(d => d.Name).ToArray());
        }

        /// <summary>
        /// 同键不同 schema = 两个插件对同一条操作给出了不同的受理面。
        /// 随便留一条会让调用方按错的 schema 发请求,而错的那一半会在绑定期才炸 —— 必须当场暴露。
        /// </summary>
        [Fact]
        public void TheSameKeyWithDifferentSchemas_IsRejectedLoudly()
        {
            var first = new OperationCatalog<Ctx>();
            first.Register<Params, Result>("clash", "1.0.0",
                TargetScopeSelector.RhinoDocument, OperationMutability.ReadOnly, (ctx, p) => new Result());

            var second = new OperationCatalog<Ctx>();
            second.Register<Result, Params>("clash", "1.0.0",
                TargetScopeSelector.RhinoDocument, OperationMutability.ReadOnly, (ctx, p) => new Params());

            CapabilityRegistry.Register("test-rhino", first.Describe);
            CapabilityRegistry.Register("test-gh", second.Describe);

            var failure = Assert.Throws<InvalidOperationException>(() => CapabilityRegistry.DescribeAll());
            Assert.Contains("clash", failure.Message);
        }

        [Fact]
        public void TheCatalogHash_ChangesWhenAProviderJoinsOrLeaves()
        {
            CapabilityRegistry.Register("test-rhino", Catalog(TargetScopeSelector.RhinoDocument, "create_object").Describe);
            string alone = CapabilityRegistry.DescribeAll().CatalogHash;

            CapabilityRegistry.Register("test-gh", Catalog(TargetScopeSelector.GhDocument, "gh_add_component").Describe);
            string together = CapabilityRegistry.DescribeAll().CatalogHash;

            Assert.NotEqual(alone, together);

            CapabilityRegistry.Unregister("test-gh");
            Assert.Equal(alone, CapabilityRegistry.DescribeAll().CatalogHash);
        }

        [Fact]
        public void RegisteringTheSameKeyTwice_ReplacesRatherThanDuplicates()
        {
            CapabilityRegistry.Register("test-rhino", Catalog(TargetScopeSelector.RhinoDocument, "old_name").Describe);
            CapabilityRegistry.Register("test-rhino", Catalog(TargetScopeSelector.RhinoDocument, "new_name").Describe);

            string[] names = CapabilityRegistry.DescribeAll().Operations.Select(d => d.Name).ToArray();

            Assert.Contains("new_name", names);
            Assert.DoesNotContain("old_name", names);
        }

        [Theory]
        [InlineData("")]
        [InlineData("   ")]
        public void ADegenerateProviderKey_IsRejected(string key)
        {
            Assert.Throws<ArgumentException>(() => CapabilityRegistry.Register(key, () => new CapabilityCatalog()));
        }

        /// <summary>
        /// 差集是 `load_grasshopper` 把新能力交到调用方手里的那条路(见
        /// <c>CapabilityRegistry.NewOperationKeysSince</c> 的文档)。
        ///
        /// 2026-09-01 windows-test-host 真机:agent 在加载 GH **之前**描述过一次能力,加载之后
        /// 按 `target=Grasshopper` 再问就是 `OperationNotFound`,于是它从此看不到那 32 条,
        /// 只好把 GH 当 C# 执行器用。这几条守的就是那个缺口。
        /// </summary>
        [Fact]
        public void NewKeysSince_ReturnsOnlyWhatAppearedAfterwards()
        {
            CapabilityRegistry.Register(keys[0], () => Catalog(TargetScopeSelector.RhinoDocument, "a_one", "a_two").Describe());
            string[] before = CapabilityRegistry.OperationKeys();

            CapabilityRegistry.Register(keys[1], () => Catalog(TargetScopeSelector.GhDocument, "b_one", "b_two").Describe());

            Assert.Equal(new[] { "b_one@1.0.0", "b_two@1.0.0" }, CapabilityRegistry.DescribeAll().NewKeysSince(before));
        }

        /// <summary>幂等路径:什么都没新增就是空数组,调用方不必再去分辨「刚加载」还是「本来就有」。</summary>
        [Fact]
        public void NewKeysSince_IsEmptyWhenNothingWasAdded()
        {
            CapabilityRegistry.Register(keys[0], () => Catalog(TargetScopeSelector.RhinoDocument, "a_one").Describe());
            string[] before = CapabilityRegistry.OperationKeys();

            Assert.Empty(CapabilityRegistry.DescribeAll().NewKeysSince(before));
        }

        /// <summary>旧名单为空/为 null 时退化成全集 —— 取不到旧名单的宿主据此仍能报出全部可用算子。</summary>
        [Fact]
        public void NewKeysSince_WithNoBaselineReturnsEverything()
        {
            CapabilityRegistry.Register(keys[0], () => Catalog(TargetScopeSelector.RhinoDocument, "a_one").Describe());

            Assert.Contains("a_one@1.0.0", CapabilityRegistry.DescribeAll().NewKeysSince(null));
            Assert.Contains("a_one@1.0.0", CapabilityRegistry.DescribeAll().NewKeysSince(System.Array.Empty<string>()));
        }

        /// <summary>名单去重且序稳定:调用方会把它直接印进自己的上下文,顺序抖动会造成无谓的 diff。</summary>
        [Fact]
        public void OperationKeys_AreDistinctAndOrdinallySorted()
        {
            CapabilityRegistry.Register(keys[0], () => Catalog(TargetScopeSelector.RhinoDocument, "z_op", "a_op").Describe());
            CapabilityRegistry.Register(keys[1], () => Catalog(TargetScopeSelector.RhinoDocument, "a_op", "m_op").Describe());

            string[] names = CapabilityRegistry.OperationKeys();

            Assert.Equal(names.Distinct().ToArray(), names);
            Assert.Equal(names.OrderBy(x => x, System.StringComparer.Ordinal).ToArray(), names);
        }


        /// <summary>
        /// 名单与指纹必须来自**同一次**快照 —— 调用方拿这两样正是为了互相印证,
        /// 分两次去取会让它们可能反映两个不同时刻的注册面。
        /// </summary>
        [Fact]
        public void NewKeysSince_HashComesFromTheSameSnapshot()
        {
            CapabilityRegistry.Register(keys[0], () => Catalog(TargetScopeSelector.RhinoDocument, "a_one").Describe());
            string[] before = CapabilityRegistry.OperationKeys();
            CapabilityRegistry.Register(keys[1], () => Catalog(TargetScopeSelector.GhDocument, "b_one").Describe());

            CapabilityCatalog snapshot = CapabilityRegistry.DescribeAll();
            string[] added = snapshot.NewKeysSince(before);

            Assert.Equal(new[] { "b_one@1.0.0" }, added);
            Assert.Equal(CapabilityRegistry.DescribeAll().CatalogHash, snapshot.CatalogHash);
            Assert.NotEqual("", snapshot.CatalogHash);
        }

    }
}
