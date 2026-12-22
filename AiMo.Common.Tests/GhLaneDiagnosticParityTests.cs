// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text.RegularExpressions;
using AiMo.Common.Execution;
using AiMo.TestSupport;

namespace AiMo.Common.Tests;

public class GhLaneDiagnosticParityTests
{
    [Fact]
    public void GhLaneRoutingRefusalUsesTheSameCloudAndHostWording()
    {
        var source = File.ReadAllText(Path.Combine(RepoLayout.Root, "apps", "cloud", "src", "rhino-code-validation.ts"));
        var message = Regex.Match(source, @"GH_RHINO_MESSAGE = '([^']+)'");
        Assert.True(message.Success);
        Assert.Equal(GhLaneDiagnostic.Message, message.Groups[1].Value);
    }

    [Theory]
    [InlineData("CS0246", "The type 'GH_IO' could not be found", true)]
    [InlineData("CS0234", "'Grasshopper' does not exist in this namespace", true)]
    [InlineData("CS0246", "GH_Count could not be found", false)]
    [InlineData("CS0103", "The name 'Grasshopper' does not exist in the current context", true)]
    [InlineData("CS0400", "The namespace 'GH_IO' could not be found in the global namespace", true)]
    public void GhLaneHostCompilerFallbackRemainsAuthoritative(string code, string message, bool expected)
        => Assert.Equal(expected, GhLaneDiagnostic.IsMissingGhType(code, message));

    [Theory]
    [InlineData("[CS0103] Line 2: The name 'Grasshopper' does not exist in the current context", true)]
    [InlineData("source.cs(2,3): error CS0400: The namespace 'GH_IO' could not be found", true)]
    [InlineData("[CS0103] Line 2: The name 'GH_Count' does not exist in the current context", false)]
    [InlineData("[CS1002] Line 2: ; expected (from: Grasshopper.cs)", false)]
    [InlineData("[CS0103] Line 2: The name 'Other' does not exist (from: 'Grasshopper')", false)]
    public void GhLaneHostCompilerReadsDiagnosticArguments(string diagnostic, bool expected)
        => Assert.Equal(expected, GhLaneDiagnostic.IsMissingGhTypeInDiagnostics(diagnostic));
}
