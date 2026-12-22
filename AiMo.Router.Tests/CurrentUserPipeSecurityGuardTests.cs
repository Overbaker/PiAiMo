// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text.RegularExpressions;
using System.Xml.Linq;
using AiMo.TestSupport;

namespace AiMo.Router.Tests;

public class CurrentUserPipeSecurityGuardTests
{
    static readonly string SecurityPath = RepoLayout.PathOf(
        RepoProject.Contracts, "Transport", "CurrentUserPipeSecurity.cs");

    [Theory]
    [InlineData("RouterNamedPipes/RouterPipeServer.cs")]
    [InlineData("Core/Pipeline/ControlPipeServerBase.cs")]
    [InlineData("Core/Pipeline/SessionPipeServerBase.cs")]
    public void EveryServerUsesTheSharedFactory(string logicalPath)
    {
        AssertSharedFactory(File.ReadAllText(RepoLayout.Resolve(logicalPath)));
    }

    [Fact]
    public void NoPipeCreationOrAclPolicyEscapesTheSharedFactory()
    {
        RepoProject[] projects =
        {
            RepoProject.Contracts, RepoProject.Core, RepoProject.Rhino,
            RepoProject.Grasshopper, RepoProject.RouterNamedPipes,
        };
        string[] paths = projects.SelectMany(RepoLayout.ProductionSources).ToArray();
        Assert.NotEmpty(paths);
        Assert.Contains(SecurityPath, paths);

        foreach (string path in paths.Where(path => path != SecurityPath))
        {
            string code = StripComments(File.ReadAllText(path));
            Assert.False(HasDirectCreation(code), $"Pipe creation bypasses the shared ACL factory: {path}");
            Assert.DoesNotMatch(@"\bnew\s+PipeSecurity\s*\(", code);
        }
    }

    [Fact]
    public void BothRuntimeBranchesUseTheSameSecurityAndNonInheritedHandle()
    {
        AssertRuntimeBranches(File.ReadAllText(SecurityPath));
    }

    [Fact]
    public void AclPackageIsOnlyAddedForNet8()
    {
        XElement project = XDocument.Load(RepoLayout.ProjectFile(RepoProject.Contracts)).Root!;
        XElement reference = Assert.Single(project.Descendants("PackageReference")
            .Where(item => (string?)item.Attribute("Include") == "System.IO.Pipes.AccessControl"));
        string? condition = (string?)reference.Attribute("Condition")
            ?? (string?)reference.Parent!.Attribute("Condition");
        Assert.Equal("'$(TargetFramework)' == 'net8.0'", condition);
        Assert.Equal("5.0.0", (string?)reference.Attribute("Version"));
    }

    // Negative controls execute the same assertions against mutated production source.
    // A guard that merely passes the present source must also reject the insecure variants.
    [Theory]
    [InlineData("RouterNamedPipes/RouterPipeServer.cs", "new NamedPipeServerStream(")]
    [InlineData("Core/Pipeline/ControlPipeServerBase.cs", "new NamedPipeServerStream(")]
    [InlineData("Core/Pipeline/SessionPipeServerBase.cs", "new NamedPipeServerStream(")]
    [InlineData("RouterNamedPipes/RouterPipeServer.cs", "NamedPipeServerStreamAcl.Create(")]
    [InlineData("Core/Pipeline/ControlPipeServerBase.cs", "NamedPipeServerStreamAcl.Create(")]
    [InlineData("Core/Pipeline/SessionPipeServerBase.cs", "NamedPipeServerStreamAcl.Create(")]
    public void SharedFactoryGuardRejectsCreationBypass(string logicalPath, string replacement)
    {
        string source = File.ReadAllText(RepoLayout.Resolve(logicalPath));
        string mutant = source.Replace("CurrentUserPipeSecurity.Create(", replacement, StringComparison.Ordinal);
        Assert.NotEqual(source, mutant);
        Assert.ThrowsAny<Xunit.Sdk.XunitException>(() => AssertSharedFactory(mutant));
    }

    [Theory]
    [InlineData("pipeSecurity, HandleInheritability.None", "null, HandleInheritability.None")]
    [InlineData("HandleInheritability.None", "HandleInheritability.Inheritable")]
    [InlineData("#if NETFRAMEWORK", "#if NEVER")]
    public void RuntimeBranchGuardRejectsUnsafeVariants(string original, string replacement)
    {
        string source = File.ReadAllText(SecurityPath);
        string mutant = source.Replace(original, replacement, StringComparison.Ordinal);
        Assert.NotEqual(source, mutant);
        Assert.ThrowsAny<Xunit.Sdk.XunitException>(() => AssertRuntimeBranches(mutant));
    }

    static void AssertSharedFactory(string source)
    {
        string code = StripComments(source);
        Assert.False(HasDirectCreation(code), "Server must use CurrentUserPipeSecurity.Create.");
        Assert.Single(Regex.Matches(code, @"\bCurrentUserPipeSecurity\s*\.\s*Create\s*\(").Cast<Match>());
    }

    static void AssertRuntimeBranches(string source)
    {
        string code = StripComments(source);
        Assert.Matches(@"PipeSecurity\s+pipeSecurity\s*=\s*ForCurrentUser\(\)\s*;\s*#if NETFRAMEWORK", code);
        Match branches = Regex.Match(code, @"#if NETFRAMEWORK\s+(.*?)#else\s+(.*?)#endif", RegexOptions.Singleline);
        Assert.True(branches.Success, "The secure pipe APIs must be selected by target runtime.");
        string net48 = branches.Groups[1].Value;
        string net8 = branches.Groups[2].Value;
        Assert.Contains("new NamedPipeServerStream(", net48, StringComparison.Ordinal);
        Assert.DoesNotContain("NamedPipeServerStreamAcl.Create", net48, StringComparison.Ordinal);
        Assert.Contains("NamedPipeServerStreamAcl.Create(", net8, StringComparison.Ordinal);
        Assert.DoesNotContain("new NamedPipeServerStream(", net8, StringComparison.Ordinal);
        foreach (string branch in new[] { net48, net8 })
        {
            Assert.Matches(@"options,\s*inBufferSize,\s*outBufferSize,\s*pipeSecurity,\s*HandleInheritability\.None", branch);
        }
    }

    static bool HasDirectCreation(string code) => Regex.IsMatch(code,
        @"\bnew\s+(?:global::)?(?:System\.IO\.Pipes\.)?NamedPipeServerStream\s*\("
        + @"|\bNamedPipeServerStreamAcl\s*\.\s*Create\s*\(");

    static string StripComments(string source) => Regex.Replace(
        Regex.Replace(source, @"/\*.*?\*/", "", RegexOptions.Singleline), @"//[^\n]*", "");
}
