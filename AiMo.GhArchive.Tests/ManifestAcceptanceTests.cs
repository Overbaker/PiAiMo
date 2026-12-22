// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using AiMo.Common.Canvas;
using GH_IO.Serialization;
using GH_IO.Types;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.GhArchive.Tests
{
    /// <summary>块 H 的验收与 P7（tasks 8.17–8.20）。</summary>
    public class ManifestAcceptanceTests
    {
        static string SampleDirectory => RepoLayout.RootPath("TestData", "gh-samples");

        static GhAssetManifest Build(string fileName)
            => GhAssetManifestBuilder.Build(Path.Combine(SampleDirectory, fileName));

        // ---------------------------------------------------------- P7

        /// <summary>
        /// P7 事实与推断分离：**推断出来的东西必须带来源标注**。
        ///
        /// 这份清单里只有三样是推断：用途文本（谁写的）、采集来源（哪条 lane）、分块边界（作者圈的还是算出来的）。
        /// 三者各自带标注，因而调用方能判断该给多少信任。
        /// </summary>
        [PrivateSampleFact("private-plugin-canvas.gh")]
        public void EveryInferredValueCarriesItsProvenance()
        {
            GhAssetManifest manifest = Build("private-plugin-canvas.gh");

            Assert.Contains(manifest.Purpose.Source, new[]
            {
                GhPurposeSource.NotProvided, GhPurposeSource.Generated, GhPurposeSource.Human,
            });
            Assert.Equal(WireGraphSource.ArchiveFile, manifest.WireGraph.Source);
            Assert.All(manifest.Units, unit => Assert.Contains(unit.Origin, new[]
            {
                GhUnitOrigin.AuthorGroup, GhUnitOrigin.ConnectedComponent, GhUnitOrigin.Ungrouped,
            }));
        }

        /// <summary>
        /// P7 的证伪半边：契约里**不得出现**任何把推断说成硬事实的字段。
        ///
        /// 具体拦的是 `IsNative` 这一类——归档只记录"这个对象没有库归属"，
        /// 它推不出"这是原生电池"：Galapagos 与 Kangaroo 由宿主内置登记，同样不带库归属，
        /// 却恰恰是最难用代码替代的东西。给它加个 `IsNative=true` 就是把一个推断印成了事实。
        /// </summary>
        [Theory]
        [InlineData("IsNative")]
        [InlineData("IsBuiltIn")]
        [InlineData("IsThirdParty")]
        [InlineData("HasThirdParty")]
        public void NoContractFieldRestatesAnInferenceAsAFact(string forbidden)
        {
            Type[] canvasTypes = typeof(WireGraphResult).Assembly.GetTypes()
                .Where(type => string.Equals(type.Namespace, "AiMo.Common.Canvas", StringComparison.Ordinal))
                .ToArray();

            string[] offenders = canvasTypes
                .SelectMany(type => type.GetProperties(BindingFlags.Public | BindingFlags.Instance)
                    .Select(property => type.Name + "." + property.Name))
                .Where(name => name.EndsWith("." + forbidden, StringComparison.Ordinal))
                .ToArray();

            Assert.True(offenders.Length == 0, "Inference dressed up as fact: " + string.Join(", ", offenders));
        }

        // ---------------------------------------------------------- 8.17 cluster

        /// <summary>
        /// 8.17 哨兵：**四份样本里一个 cluster 都没有**，所以内部依赖展开这件事本轮无从验证。
        ///
        /// 照着文档写一个未经真实文件检验的分支，本 change 已经吃过一次亏——
        /// `.ghx` 那条按文档写的路径，在第一份真 `.ghx` 上就因为 BOM 直接挂了。
        /// 与其猜 chunk 叫 `ClusterDocument` 还是别的，不如把"当前语料库无 cluster"这个事实钉住：
        /// 哪天有人加进一份带 cluster 的样本，这条会变红，提醒去补实现而不是让它静默走普通对象路径。
        ///
        /// ⚠ 顺带说明：cluster 本身**是** `IGH_DocumentObject`，它的连线拓扑照常被采集，
        /// 缺的只是"把它内部用到的库并进顶层 `Libraries[]`"这一层。
        /// </summary>
        [Fact]
        public void NoSampleContainsAClusterSoTheNestedDependencyPathStaysUnverified()
        {
            string[] withClusters = Directory
                .GetFiles(SampleDirectory, "sample-*")
                .Where(HasClusterChunk)
                .Select(Path.GetFileName)
                .ToArray()!;

            Assert.True(
                withClusters.Length == 0,
                "A sample now contains a cluster; task 8.17 can and should be implemented: "
                    + string.Join(", ", withClusters));
        }

        static bool HasClusterChunk(string path)
        {
            GH_Archive archive = GhArchiveReader.ReadFile(path);
            GH_IChunk? objects = archive.GetRootNode?.FindChunk("Definition")?.FindChunk("DefinitionObjects");
            if (objects == null) return false;

            return objects.Chunks.Cast<GH_IChunk>()
                .Where(chunk => chunk.Name == "Object")
                .Select(item => item.Chunks?.Cast<GH_IChunk>().FirstOrDefault(child => child.Name == "Container"))
                .Where(container => container != null)
                .SelectMany(container => container!.Chunks.Cast<GH_IChunk>())
                .Any(child => child.Name.IndexOf("Cluster", StringComparison.OrdinalIgnoreCase) >= 0
                    || child.Name.IndexOf("Encrypted", StringComparison.OrdinalIgnoreCase) >= 0);
        }

        // ---------------------------------------------------------- 8.20 验收

        /// <summary>
        /// 8.20 ①**文档级**：这些字段合起来要能回答"什么时候该调出这个 `.gh`"。
        /// 用一份同时含第三方插件与原生几何算子的真实画布验收。
        /// </summary>
        [PrivateSampleFact("private-plugin-canvas.gh")]
        public void DocumentLevelFactsAnswerWhetherThisAssetIsWorthOpening()
        {
            GhAssetManifest manifest = Build("private-plugin-canvas.gh");
            GhAssetDigest digest = GhAssetDigestExporter.From(manifest);

            // 能不能跑：五个第三方库连显示名与程序集名一并给出。
            Assert.Equal(5, manifest.Libraries.Length);
            Assert.All(manifest.Libraries, library => Assert.NotEqual("", library.Name));
            Assert.Contains(manifest.Libraries, library => library.AssemblyFullName != "");
            Assert.True(digest.HasNonCoreLibraries);

            // 值不值得打开：规模与接口候选。
            Assert.Equal(706, digest.ObjectCount);
            Assert.True(digest.WireCount > 0);
            Assert.NotEmpty(manifest.Interface.EntryCandidates);
            Assert.NotEmpty(manifest.Interface.ExitCandidates);

            // 是不是同一份：内容寻址的新鲜度键。
            Assert.Equal(64, digest.ContentHash.Length);
            Assert.NotEqual(default, manifest.ModifiedAt);
        }

        /// <summary>
        /// 8.20 ②**组团级**：这些字段合起来要能支撑"照着这一块写出等价代码"。
        ///
        /// 判据落在**每个作者分组**上，而不是抽样：成员、用到哪些库、这块的输入输出，缺一样就写不出来。
        /// ⛔ 这里刻意不检查"是否易读"——那不可测；可测的是**材料齐不齐**。
        /// </summary>
        [PrivateSampleFact("private-plugin-canvas.gh")]
        public void UnitLevelFactsSupplyEnoughToRewriteABlockInCode()
        {
            GhAssetManifest manifest = Build("private-plugin-canvas.gh");
            GhUnit[] authored = manifest.Units
                .Where(unit => unit.Origin == GhUnitOrigin.AuthorGroup).ToArray();

            Assert.NotEmpty(authored);
            Assert.All(authored, unit =>
            {
                Assert.NotEmpty(unit.MemberIds);
                Assert.NotEmpty(unit.EntryCandidates);
                Assert.NotEmpty(unit.ExitCandidates);
            });

            // 成员要能在图里查到自己是什么——类型标识与库归属都在 WireObject 上。
            var objects = manifest.WireGraph.Objects.ToDictionary(item => item.Id);
            GhUnit withPlugin = Assert.Single(authored
                .Where(unit => unit.LibraryIds.Length > 0)
                .OrderByDescending(unit => unit.MemberIds.Length)
                .Take(1));

            Assert.All(withPlugin.MemberIds.Where(objects.ContainsKey), id =>
            {
                Assert.NotEqual(Guid.Empty, objects[id].ComponentGuid);
                Assert.NotEqual("", objects[id].Name);
            });
        }

        /// <summary>
        /// 8.20 的反面：清单**不承诺**它给不出的东西。
        /// 归档填不出的字段一律走声明，⛔ 不得用空值冒充"确实没有"——
        /// agent 不能在一块自己读不全的画布上做判断，而它得先知道自己读不全。
        /// </summary>
        [PrivateSampleFact("private-plugin-canvas.gh")]
        public void TheManifestDeclaresWhatItCannotSupply()
        {
            GhAssetManifest manifest = Build("private-plugin-canvas.gh");

            Assert.Contains(UnavailableFieldPath.WireGraphObjectCategory, manifest.UnavailableFields);
            Assert.Contains(UnavailableFieldPath.WireGraphInputTypeName, manifest.UnavailableFields);
            Assert.All(manifest.UnavailableFields, path => Assert.True(UnavailableFieldPath.IsKnown(path)));
        }

    }
}
