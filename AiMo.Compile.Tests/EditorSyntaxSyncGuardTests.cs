// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.TestSupport;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace AiMo.Compile.Tests;

public class EditorSyntaxSyncGuardTests
{
    private static bool DelegatesSync(string text)
    {
        var method = CSharpSyntaxTree.ParseText(text).GetRoot().DescendantNodes()
            .OfType<MethodDeclarationSyntax>().Single(m => m.Identifier.ValueText == "SyncModifyToScript");
        return method.DescendantNodes().OfType<InvocationExpressionSyntax>().Any(call =>
            call.Expression.ToString() == "Script.ApplySyntaxResult"
            && call.ArgumentList.Arguments.FirstOrDefault()?.Expression.ToString() == "result");
    }

    [Fact]
    public void EditorUsesTheTestedSyntaxSyncIncludingMetadata()
    {
        string text = File.ReadAllText(RepoLayout.PathOf(RepoProject.Editor, "CodeScripts", "ScriptManager.cs"));
        Assert.True(DelegatesSync(text));
    }

    [Theory]
    [InlineData("void SyncModifyToScript(object result) { /* Script.ApplySyntaxResult(result, out bool changed); */ }")]
    [InlineData("void SyncModifyToScript(object result) { Script.SetUsingCode(result.Usings); }")]
    [InlineData("void SyncModifyToScript(object result) { Script.ApplySyntaxResult(stale, out bool changed); }")]
    public void DisconnectedOrStaleSyncIsRejected(string body)
    {
        Assert.False(DelegatesSync("class Manager { " + body + " }"));
    }
}
