// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Xml.Linq;
using AiMo.TestSupport;

namespace AiMo.Router.Tests;

/// <summary>
/// 离线归档路径的**出货**守卫(task 1.4)。
///
/// 这一组挡的不是逻辑错误,而是「测试全绿、真机装载即炸」那一类:
/// <c>AiMo.GhArchive</c> 自己的 92 条测试从来都是绿的,可它此前**没有任何生产工程引用**,
/// 于是那两条离线算子在真机上根本不存在。断言行为而不断言出货,正是那个洞的成因。
///
/// 两条分别守着两种失效:
/// 1. <c>GH_IO.dll</c> 不在 router 产物旁 —— <c>&lt;Reference&gt;</c> 不传递给消费者,
///    只引用 <c>AiMo.GhArchive</c> 拿不到它。
/// 2. <c>System.Drawing.EnableUnixSupport</c> 是 runtimeconfig 属性,**类库的 template 不传播给宿主**;
///    漏配时 <c>GH_Item.ReadBinaryData</c> 在反序列化当场抛 PlatformNotSupportedException,
///    而报错指向 GDI+,极易被误诊成缺 native 库。
/// </summary>
public class RouterOfflineArchivePackagingGuardTests
{
    static readonly string RepoRoot = RepoLayout.Root;

    static string OutputPath(string fileName) =>
        RepoLayout.PathOf(RepoProject.Output, "lib", fileName);

    [Fact]
    public void RouterReferencesTheArchiveProjectAndBindsGhIoItself()
    {
        XDocument project = XDocument.Load(RepoLayout.ProjectFile(RepoProject.Router));

        Assert.Contains(
            project.Descendants("ProjectReference"),
            element => ((string?)element.Attribute("Include") ?? "").EndsWith(
                $"{RepoLayout.ProjectName(RepoProject.GhArchive)}.csproj", StringComparison.Ordinal));

        XElement grasshopper = Assert.Single(project.Descendants("PackageReference")
            .Where(element => (string?)element.Attribute("Include") == "Grasshopper"));
        // 整包引用会把 RhinoCommon 拖进 router,而「离线读归档不需要 Rhino」当场失效且编译期全绿。
        Assert.Equal("all", (string?)grasshopper.Attribute("ExcludeAssets"));

        Assert.Contains(
            project.Descendants("Reference"),
            element => (string?)element.Attribute("Include") == "GH_IO");
    }

    [Fact]
    public void TheUnixSupportSwitchIsDeclaredOnTheRouterItselfAndReachesItsRuntimeConfig()
    {
        string template = File.ReadAllText(
            RepoLayout.PathOf(RepoProject.Router, "runtimeconfig.template.json"));
        Assert.Contains("System.Drawing.EnableUnixSupport", template);

        // template 只证明"声明了"。真正决定运行期行为的是生成出来的那份 runtimeconfig。
        string generated = OutputPath($"{RepoLayout.AssemblyName(RepoProject.Router)}.runtimeconfig.json");
        Assert.True(File.Exists(generated), $"Router runtimeconfig missing; build AiMo.Router first: {generated}");
        Assert.Contains("System.Drawing.EnableUnixSupport", File.ReadAllText(generated));
    }

    [Fact]
    public void TheArchiveAssemblyAndGhIoBothLandNextToTheRouter()
    {
        foreach (string fileName in new[] { $"{RepoLayout.AssemblyName(RepoProject.GhArchive)}.dll", "GH_IO.dll" })
        {
            string path = OutputPath(fileName);
            Assert.True(File.Exists(path), $"Offline archive path is not shipped with the router: {path}");
        }
    }
}
