// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Installation;
using AiMo.TestSupport;
using System.Xml.Linq;

namespace AiMo.Router.Tests;

public class SetupPolicyTests
{
    [Theory]
    [InlineData(false, null, false, 5)]
    [InlineData(false, 0, true, 5)]
    [InlineData(true, null, true, 6)]
    [InlineData(true, 1603, true, 6)]
    [InlineData(true, 1618, true, 6)]
    [InlineData(true, 3010, false, 3010)]
    [InlineData(true, 1641, false, 3010)]
    [InlineData(true, 0, false, 7)]
    [InlineData(true, 0, true, 0)]
    public void PrerequisiteDecisionsPreserveFailureAndRestart(bool exited, int? vendor, bool verified, int expected) =>
        Assert.Equal(expected, SetupPolicy.AfterInstall(exited, vendor, verified));

    [Theory]
    [InlineData("Microsoft.NETCore.App 8.0.31 [C:\\Program Files\\dotnet]", false)]
    [InlineData("Microsoft.WindowsDesktop.App 8.0.31", false)]
    [InlineData("Microsoft.WindowsDesktop.App 8.0.31 [C:\\Program Files (x86)\\dotnet]", false)]
    [InlineData("Microsoft.WindowsDesktop.App 8.0.31 [C:\\Program Files\\dotnet]", true)]
    [InlineData("Microsoft.WindowsDesktop.App 9.0.1 [C:\\Program Files\\dotnet]", false)]
    public void OnlyTheDesktopRuntimeSatisfiesTheRequirement(string lines, bool expected) =>
        Assert.Equal(expected, SetupPolicy.HasDesktopRuntime(lines));

    [Theory]
    [InlineData("../outside.dll", false)]
    [InlineData("/absolute.dll", false)]
    [InlineData("lib\\node.exe", false)]
    [InlineData("lib/a.dll:stream", false)]
    [InlineData("lib/CON.txt", false)]
    [InlineData("lib/space /file", false)]
    [InlineData("lib/file.", false)]
    [InlineData("lib//file", false)]
    [InlineData("lib/$INSTDIR.dll", false)]
    [InlineData("lib/runtime/node.exe", true)]
    public void ManifestPathsCannotEscapeOrAliasWindowsNames(string name, bool expected) =>
        Assert.Equal(expected, SetupPolicy.SafeRelativeName(name));

    [Theory]
    [InlineData("", "\"\"")]
    [InlineData("C:\\Program Files\\AiMoOutput", "\"C:\\Program Files\\AiMoOutput\"")]
    [InlineData("C:\\", "\"C:\\\\\"")]
    [InlineData("a\"b", "\"a\\\"b\"")]
    public void NativeArgumentsPreserveSpacesQuotesAndTrailingSlashes(string value, string expected) =>
        Assert.Equal(expected, SetupPolicy.QuoteArgument(value));

    [Fact]
    public void SetupIsAFrameworkBootstrapNotANet8ApplicationOrLinkedSourceCopy()
    {
        var project = XDocument.Load(RepoLayout.ProjectFile(RepoProject.Setup));
        Assert.Equal("net48", project.Descendants("TargetFramework").Single().Value);
        Assert.Equal("x64", project.Descendants("PlatformTarget").Single().Value);
        Assert.Equal(RepoLayout.ProjectName(RepoProject.Setup), project.Descendants("AssemblyName").Single().Value);
        Assert.Empty(project.Descendants("Compile"));
        Assert.Single(project.Descendants("ProjectReference"));
        Assert.EndsWith(RepoLayout.ProjectName(RepoProject.Contracts) + ".csproj", project.Descendants("ProjectReference").Single().Attribute("Include")!.Value);
        string nsi = File.ReadAllText(Path.Combine(RepoLayout.Root, "deploy", "workbench", "windows", "AiMoOutput.nsi"));
        Assert.DoesNotContain("powershell", nsi, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(".ps1", nsi, StringComparison.OrdinalIgnoreCase);
        foreach (string path in RepoLayout.ProductionSources(RepoProject.Setup))
        {
            string source = File.ReadAllText(path);
            Assert.DoesNotContain("powershell", source, StringComparison.OrdinalIgnoreCase);
            Assert.DoesNotContain("ExecutionPolicy", source, StringComparison.OrdinalIgnoreCase);
        }
        Assert.Contains("528040", nsi);
        Assert.Equal(2, System.Text.RegularExpressions.Regex.Matches(nsi, "!insertmacro ExtractSetupHelper").Count);
    }
}
