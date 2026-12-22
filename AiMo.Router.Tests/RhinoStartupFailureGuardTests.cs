// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.TestSupport;

namespace AiMo.Router.Tests;

public class RhinoStartupFailureGuardTests
{
    [Fact]
    public void RhinoStartupFailuresUseCommandLineWithoutModalDialogs()
    {
        var source = File.ReadAllText(Path.Combine(RepoLayout.DirectoryOf(RepoProject.Rhino), "Main", "AimoStartExternal.cs"));
        Assert.DoesNotContain("MessageBox", source);
        Assert.DoesNotContain("ShowModal", source);
        Assert.Contains("RhinoApp.WriteLine", source);
        Assert.Contains("RhinoApp.SetCommandPrompt", source);
        Assert.Contains("AbandonSession(pipeName)", source);
    }

    [Fact]
    public void StartupFailuresOfferActionsAndPreserveCodesWithCorrectBranding()
    {
        var source = File.ReadAllText(RepoLayout.PathOf(RepoProject.Rhino, "Main", "AimoStartExternal.cs"));
        Assert.DoesNotContain("Cannot Start Aimo", source);
        Assert.DoesNotContain("[0090]", source);
        foreach (var action in new[] {
            "Open the intended Rhino document", "give it a unique name",
            "Close unused AiMo editor windows", "Wait for the current AiMo request",
            "Restart Rhino to restore the AiMo connection", "same AiMo release",
            "signed-in Windows account", "allowed to run" })
            Assert.Contains(action, source);
        Assert.Contains("({code})", source);
    }
}
