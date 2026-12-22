// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Microsoft.CodeAnalysis;
using Xunit;
using AiMo.Compile.Compilation;

namespace AiMo.Compile.Tests
{
    /// <summary>
    /// 编译引用集必须与**脚本最终运行的那个运行时**同源(task 7.1b)。
    ///
    /// 这条是被真机打出来的:插件转 net8 后,编译侧仍按注册表取 net48 的 mscorlib,
    /// 与 net8 的 RhinoCommon 混编 → 每个用到 Object/ValueType/Guid 的表达式报 **CS0012**
    /// (「类型在未引用的程序集 System.Runtime 中定义」),skill 一次也跑不起来。
    ///
    /// 既有的 `Compile_ValidSource_SucceedsAndEmitsImage` **挡不住这个回归** —— 它的源码只用
    /// `int`,单给 `System.Private.CoreLib` 也能过。所以这里专门盯住门面程序集本身。
    /// </summary>
    public class SkillCompilationReferencesTests
    {
        [Fact]
        public void RuntimeCorePaths_IncludeTheSystemRuntimeFacade()
        {
            // System.Runtime 是**门面**程序集:RhinoCommon 8 的签名引用的是它,而不是实现程序集
            // System.Private.CoreLib。少了它就是 CS0012 —— 这一条正是当初的失败点。
            IReadOnlyList<string> paths = SkillCompilationReferences.RuntimeCorePaths();

            Assert.Contains(paths, p =>
                string.Equals(Path.GetFileName(p), "System.Runtime.dll", StringComparison.OrdinalIgnoreCase));
        }

        [Fact]
        public void RuntimeCorePaths_AreRealFilesAndFreeOfEmptyEntries()
        {
            // 单文件发布下 Assembly.Location 是空串,塞进去会让 CreateFromFile 抛,
            // 比"缺引用"更难诊断。
            IReadOnlyList<string> paths = SkillCompilationReferences.RuntimeCorePaths();

            Assert.NotEmpty(paths);
            Assert.All(paths, p => Assert.False(string.IsNullOrWhiteSpace(p)));
            Assert.All(paths, p => Assert.True(File.Exists(p), $"Reference path does not exist: {p}"));
        }

        [Fact]
        public void CompilingCoreTypes_ProducesNoUnreferencedAssemblyError()
        {
            // 用 Guid / object / ValueType —— 当初每一个都报 CS0012。
            const string source = @"
public class Foo
{
    public string Bar()
    {
        System.Guid id = System.Guid.NewGuid();
        object boxed = id;
        return boxed.ToString();
    }
}";
            CompilationArtifact artifact = new SkillCompilationService()
                .Compile(source, SkillCompilationReferences.RuntimeCore(), "CoreTypes");

            string[] unreferenced = artifact.Diagnostics
                .Where(d => d.Contains("CS0012", StringComparison.Ordinal))
                .ToArray();

            Assert.True(
                unreferenced.Length == 0,
                "Core BCL types must resolve from the reference set:\n" + string.Join("\n", unreferenced));
            Assert.True(artifact.Succeeded, string.Join("\n", artifact.Diagnostics));
        }
    }
}
