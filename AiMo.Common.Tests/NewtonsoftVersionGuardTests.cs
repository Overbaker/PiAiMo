// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Xml.Linq;
using Newtonsoft.Json.Linq;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// Newtonsoft 版本守卫。
    ///
    /// AiMo.Common 会被装进 Rhino / Grasshopper 的进程,而宿主进程里加载的是**宿主自带**的
    /// Newtonsoft.Json。13.x 全系的程序集版本都是 13.0.0.0,于是版本不匹配**不会**在装载期报错 ——
    /// 它会一路潜伏到调用某个宿主没有的重载时,才以 MissingMethodException 炸开。
    /// 已经真实发生过一次:13.0.4 新增了 <c>JToken.ToString(Formatting)</c> 这一独立重载,
    /// 编译期绑上去,Rhino 8 的 13.0.3 里没有,describe_capabilities 一调即死。
    ///
    /// 所以引用版本必须**恰好**等于目标宿主附带的版本,由这里锁死。
    ///
    /// **net48 / Rhino 7 分支不需要第二条规则**(2026-08-30 在 windows-test-host 实测):
    /// 递归搜过整个 <c>C:\Program Files\Rhino 7</c>,**一个 Newtonsoft.Json.dll 都没有**;
    /// Rhino 8 的 System\ 与 System\netcore\ 下则各有一份 13.0.3.27908。
    /// 即:Rhino 7 宿主根本不提供这个库,net48 产物**必须自带**一份(构建确实把它复制进
    /// <c>AiMoOutput/net48/</c>),因此不存在"与宿主版本不一致"这个问题 —— 上面那条锁死
    /// 只对 Rhino 8 有意义,而同一个版本号对两边都成立。
    /// 别为了"兼容 Rhino 7"去改这个版本号:那样只会破坏 Rhino 8 那一边。
    /// </summary>
    public class NewtonsoftVersionGuardTests
    {
        /// <summary>Rhino 8 在 System\ 与 System\netcore\ 下附带的版本(实测 13.0.3.27908)。</summary>
        const string HostNewtonsoftVersion = "13.0.3";

        static string RepoRoot => RepoLayout.Root;

        [Fact]
        public void ControlContracts_PinsTheExactVersionTheHostShips()
        {
            XDocument project = XDocument.Load(RepoLayout.ProjectFile(RepoProject.Contracts));

            string version = project.Descendants("PackageReference")
                .Where(x => (string?)x.Attribute("Include") == "Newtonsoft.Json")
                .Select(x => (string?)x.Attribute("Version") ?? "")
                .Single();

            Assert.Equal(HostNewtonsoftVersion, version);
        }

        /// <summary>
        /// 传递依赖把版本顶上去同样致命,而且不会改动那行 PackageReference。
        /// 故直接验**实际装载**的那一份 —— 任何一处上抬都会让这里变红。
        /// </summary>
        [Fact]
        public void TheResolvedAssembly_IsTheHostVersion()
        {
            Assembly newtonsoft = typeof(JToken).Assembly;
            var informational = newtonsoft
                .GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion ?? "";

            Assert.StartsWith(HostNewtonsoftVersion, informational, StringComparison.Ordinal);
        }

        /// <summary>
        /// 13.0.4 才有的那个重载必须**不存在** —— 它存在就说明我们又编译到了宿主没有的 API 上。
        /// 直接盯住这一个方法而不是版本号:版本号可以骗人(13.x 程序集版本恒为 13.0.0.0),方法表不会。
        /// </summary>
        [Fact]
        public void TheOverloadThatBrokeRhino_IsNotAvailableToBindAgainst()
        {
            MethodInfo? singleArg = typeof(JToken).GetMethod(
                "ToString",
                BindingFlags.Public | BindingFlags.Instance,
                binder: null,
                types: new[] { typeof(Newtonsoft.Json.Formatting) },
                modifiers: null);

            Assert.Null(singleArg);
        }
    }
}
