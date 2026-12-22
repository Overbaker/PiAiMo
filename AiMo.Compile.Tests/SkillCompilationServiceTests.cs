// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Reflection;
using Microsoft.CodeAnalysis;
using Xunit;
using AiMo.Compile.Compilation;

namespace AiMo.Compile.Tests
{
    public class SkillCompilationServiceTests
    {
        readonly SkillCompilationService _service = new SkillCompilationService();
        readonly IReadOnlyList<MetadataReference> _references = SkillCompilationReferences.RuntimeCore();

        [Fact]
        public void Compile_ValidSource_SucceedsAndEmitsImage()
        {
            CompilationArtifact artifact = _service.Compile(
                "public class Foo { public int Bar() => 40 + 2; }", _references, "SkillA");

            Assert.True(artifact.Succeeded);
            Assert.NotNull(artifact.Image);
            Assert.NotEmpty(artifact.Image!);
        }

        [Fact]
        public void Compile_SyntaxError_FailsWithDiagnostics()
        {
            CompilationArtifact artifact = _service.Compile(
                "public class Foo { public int Bar() => ; }", _references, "SkillB");

            Assert.False(artifact.Succeeded);
            Assert.Null(artifact.Image);
            Assert.NotEmpty(artifact.Diagnostics);
        }

        [Fact]
        public void Compile_SemanticError_FailsWithNamedDiagnostic()
        {
            CompilationArtifact artifact = _service.Compile(
                "public class Foo { public void Bar() { Undefined(); } }", _references, "SkillC");

            Assert.False(artifact.Succeeded);
            Assert.Contains(artifact.Diagnostics, d => d.Contains("Undefined"));
        }

        [Fact]
        public void EmittedAssembly_IsLoadableAndRunnable()
        {
            CompilationArtifact artifact = _service.Compile(
                "public class Calc { public int Add(int a, int b) => a + b; }", _references, "SkillD");

            Assert.True(artifact.Succeeded);
            Assembly assembly = Assembly.Load(artifact.Image!);
            Type type = assembly.GetType("Calc")!;
            object instance = Activator.CreateInstance(type)!;
            int result = (int)type.GetMethod("Add")!.Invoke(instance, new object[] { 40, 2 })!;
            Assert.Equal(42, result);
        }
    }
}
