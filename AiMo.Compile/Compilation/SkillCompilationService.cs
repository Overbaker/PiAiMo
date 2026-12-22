// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Emit;

namespace AiMo.Compile.Compilation
{
    /// <summary>
    /// 无 UI 的 C# 编译服务(Roslyn),从 WPF/RoslynPad 解耦。给定源码 + 引用集 → 发射内存程序集并收集诊断。
    /// 引用集(含 RhinoCommon/Grasshopper)由调用方注入,故编译逻辑与宿主无关、可独立测试。
    /// </summary>
    public sealed class SkillCompilationService
    {
        readonly CSharpParseOptions _parseOptions;
        readonly CSharpCompilationOptions _compilationOptions;

        public SkillCompilationService(LanguageVersion languageVersion = LanguageVersion.Latest)
        {
            _parseOptions = new CSharpParseOptions(languageVersion);
            _compilationOptions = new CSharpCompilationOptions(
                OutputKind.DynamicallyLinkedLibrary,
                optimizationLevel: OptimizationLevel.Release,
                deterministic: true);
        }

        public CompilationArtifact Compile(
            string source,
            IReadOnlyList<MetadataReference> references,
            string assemblyName,
            CancellationToken cancellationToken = default)
        {
            if (source == null) throw new ArgumentNullException(nameof(source));
            if (references == null) throw new ArgumentNullException(nameof(references));
            if (string.IsNullOrEmpty(assemblyName)) throw new ArgumentException("Assembly name is required.", nameof(assemblyName));

            SyntaxTree tree = CSharpSyntaxTree.ParseText(source, _parseOptions, cancellationToken: cancellationToken);
            CSharpCompilation compilation = CSharpCompilation.Create(
                assemblyName,
                new[] { tree },
                references,
                _compilationOptions);

            using var stream = new MemoryStream();
            EmitResult result = compilation.Emit(stream, cancellationToken: cancellationToken);

            string[] diagnostics = result.Diagnostics
                .Where(d => d.Severity == DiagnosticSeverity.Error || d.Severity == DiagnosticSeverity.Warning)
                .OrderBy(d => d.Location.SourceSpan.Start)
                .Select(d => d.ToString())
                .ToArray();

            return result.Success
                ? CompilationArtifact.Success(assemblyName, stream.ToArray(), diagnostics)
                : CompilationArtifact.Failure(assemblyName, diagnostics);
        }
    }
}
