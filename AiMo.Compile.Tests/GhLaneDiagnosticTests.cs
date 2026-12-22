// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;

namespace AiMo.Compile.Tests;

public class GhLaneDiagnosticTests
{
    [Theory]
    [InlineData("CS0246", "The type or namespace name 'Grasshopper' could not be found", true)]
    [InlineData("CS0234", "The type 'Serialization' does not exist in namespace 'GH_IO'", true)]
    [InlineData("CS0246", "The type 'Rhino.Geometry.Missing' could not be found", false)]
    [InlineData("CS1061", "Grasshopper has no member Missing", false)]
    [InlineData("CS0246", "The type 'MyGrasshopper' could not be found", false)]
    [InlineData("CS0103", "The name 'Grasshopper' does not exist in the current context", true)]
    [InlineData("CS0103", "The name 'GH_IO' does not exist in the current context", true)]
    [InlineData("CS0400", "The type or namespace name 'Grasshopper' could not be found in the global namespace", true)]
    [InlineData("CS0400", "The type or namespace name 'GH_IO' could not be found in the global namespace", true)]
    [InlineData("CS0103", "The name 'GH_Count' does not exist in the current context", false)]
    [InlineData("CS0246", "The type 'Other' could not be found (in Grasshopper code)", false)]
    [InlineData("CS0234", "The type 'Missing' does not exist in namespace 'Other.Grasshopper'", false)]
    public void OnlyMissingGhNamespaceDiagnosticsAreRoutingFailures(string code, string message, bool expected)
        => Assert.Equal(expected, GhLaneDiagnostic.IsMissingGhType(code, message));
}
