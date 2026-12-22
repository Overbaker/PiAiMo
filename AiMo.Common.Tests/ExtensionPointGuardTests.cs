// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Xunit;
using AiMo.TestSupport;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 「用户可复用产物」这条路的扩展点守卫。
    ///
    /// **该功能明确先不做**（Boss 2026-08-28 定案：只预留可能性）。这里守的不是功能，
    /// 而是**不做它的时候别把门关上** —— 下面每一条被破坏时都是**静默**的：
    /// 拆走汇总点后 `describe_capabilities` 照样跑、只是少报一半；给目录加个 `Freeze()`
    /// 之后今天所有测试照样绿。等到真要做时才发现门关了，代价是回头重开。
    ///
    /// 有意**不守**的三条（破坏时会当场编译失败或已有别的守卫覆盖）：
    /// 汇总点的活体委托形态、schema 由 DTO 反射生成、编译缓存键含宿主身份。
    /// </summary>
    [Collection(CapabilityRegistryCollection.Name)]
    public class ExtensionPointGuardTests
    {
        /// <summary>
        /// 留给用户产物的算子名前缀。**内建算子不得占用**。
        ///
        /// 现在钉住它的理由是唯一一条「不做就会被关门」的:跨 provider 的同名算子若 schema 不同,
        /// <see cref="CapabilityRegistry.DescribeAll"/> **直接抛** —— 也就是说一个用户产物撞上内建名字,
        /// 能让整台机器的发现面瘫痪。带斜杠的前缀与现有命名（`[a-z0-9_]+`）天然不可能碰撞。
        /// </summary>
        public const string ReservedUserArtifactPrefix = "u/";

        /// <summary>
        /// 跨插件共享的进程内单例必须解析到**同一份程序集**,而且那份程序集要被两个宿主插件同时引用。
        ///
        /// 这是汇总点能成立的全部前提:两个插件装进同一个 Rhino 进程、加载同一份 DLL。
        /// 把它们拆散到不同程序集,静态状态就不再共享 —— 而症状是「GH 的算子在发现面里消失」,
        /// 不是崩溃。
        /// </summary>
        [Fact]
        public void SharedProcessSingletons_LiveInTheOneAssemblyBothPluginsLoad()
        {
            Assembly home = typeof(CapabilityRegistry).Assembly;

            Assert.Same(home, typeof(RhinoDocumentIdentityMap).Assembly);
            Assert.Same(home, typeof(HostInstanceIdentity).Assembly);

            string assemblyName = home.GetName().Name!;
            foreach (RepoProject host in new[] { RepoProject.Rhino, RepoProject.Grasshopper })
            {
                string[] references = XDocument.Load(RepoLayout.ProjectFile(host))
                    .Descendants("ProjectReference")
                    .Select(x => (string?)x.Attribute("Include") ?? "")
                    .ToArray();

                Assert.True(
                    references.Any(x => x.IndexOf(assemblyName, StringComparison.OrdinalIgnoreCase) >= 0),
                    $"{RepoLayout.ProjectName(host)} 不再引用 {assemblyName}；跨插件共享的静态状态会就此断开，"
                    + "而症状是发现面少报一半，不是崩溃。");
            }
        }

        /// <summary>
        /// 目录必须保持**构建后仍可注册**。今天的用法是启动时一次性注册完，
        /// 于是给它加一个 `Freeze()` 看起来是纯粹的防御性收紧、且不会让任何测试变红 ——
        /// 但那正好关掉「运行期把用户产物注册进来」这条路。
        ///
        /// ⚠️ **已知且有意不修**：<c>registrations</c> 是无锁字典，而 <c>Prepare</c> 是分派热路径。
        /// 真要做运行期注册时必须先解决并发，见 design.md。现在补锁是为未启动的功能改热路径，不划算。
        /// </summary>
        [Fact]
        public void OperationCatalog_StaysRegisterableAfterConstruction()
        {
            Type catalog = typeof(OperationCatalog<>);

            MethodInfo? register = catalog.GetMethods(BindingFlags.Public | BindingFlags.Instance)
                .FirstOrDefault(m => m.Name == "Register");
            Assert.True(register != null, "OperationCatalog.Register 不再是公开实例方法，运行期注册这条路被关掉了。");

            string[] sealers = catalog
                .GetMembers(BindingFlags.Public | BindingFlags.Instance | BindingFlags.NonPublic)
                .Select(m => m.Name)
                .Where(name =>
                    name.IndexOf("Freeze", StringComparison.OrdinalIgnoreCase) >= 0
                    || name.IndexOf("Seal", StringComparison.OrdinalIgnoreCase) >= 0
                    || name.IndexOf("IsReadOnly", StringComparison.OrdinalIgnoreCase) >= 0)
                .ToArray();

            Assert.True(sealers.Length == 0,
                "OperationCatalog 出现了冻结语义的成员，会关掉运行期注册：" + string.Join(", ", sealers));
        }

        /// <summary>内建算子不得占用留给用户产物的前缀。</summary>
        [Fact]
        public void NoBuiltInOperation_TakesTheReservedUserArtifactPrefix()
        {
            var pattern = new Regex(@"Add<[^>]+>\(\s*""(?<name>[^""]+)""");
            var offenders = new List<string>();

            foreach (RepoProject host in new[] { RepoProject.Rhino, RepoProject.Grasshopper })
            {
                string directory = RepoLayout.PathOf(host, "Operations");
                if (!Directory.Exists(directory)) continue;

                foreach (string path in Directory.EnumerateFiles(directory, "*.cs"))
                {
                    foreach (Match match in pattern.Matches(File.ReadAllText(path)))
                    {
                        string name = match.Groups["name"].Value;
                        if (name.StartsWith(ReservedUserArtifactPrefix, StringComparison.Ordinal))
                        {
                            offenders.Add($"{Path.GetFileName(path)}: {name}");
                        }
                    }
                }
            }

            Assert.True(offenders.Count == 0,
                $"'{ReservedUserArtifactPrefix}' 是留给用户可复用产物的前缀，内建算子不得占用："
                + string.Join(", ", offenders));
        }
    }
}
