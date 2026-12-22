// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Router.Tests;

public class SetupFaultCheckpointTests
{
    [Fact]
    public void InjectionBodyAndBuildMarkerAreConditionalAndSandboxBound()
    {
        string source = File.ReadAllText(AiMo.TestSupport.RepoLayout.PathOf(AiMo.TestSupport.RepoProject.Setup, "SetupCheckpoint.cs"));
        Assert.Contains("[Conditional(\"AIMO_SETUP_FAULT_TEST\")]", source);
        Assert.Contains("#if AIMO_SETUP_FAULT_TEST", source);
        Assert.True(source.IndexOf("#if AIMO_SETUP_FAULT_TEST", StringComparison.Ordinal) < source.IndexOf("AIMO_SETUP_FAULT_INJECTION_BUILD", StringComparison.Ordinal));
        Assert.Contains("Environment.UserName != \"WDAGUtilityAccount\"", source);
        Assert.Contains(@"C:\AiMoInput\faulthelper\", source);
        Assert.Contains("output.Flush(true)", source);
        Assert.Contains("File.Move(path + \".tmp\", path)", source);
        Assert.DoesNotContain("Process.GetCurrentProcess().Kill", source);
    }

    [Fact]
    public void FaultBuildAppendsRatherThanReplacesFrameworkCompilerSymbols()
    {
        string project = File.ReadAllText(AiMo.TestSupport.RepoLayout.ProjectFile(AiMo.TestSupport.RepoProject.Setup));
        Assert.Contains("Condition=\"'$(SetupFaultTest)' == 'true'\"", project);
        Assert.Contains("$(DefineConstants);AIMO_SETUP_FAULT_TEST", project);
        Assert.Contains(@".aimo-build\setup-fault\", project);
    }
}
