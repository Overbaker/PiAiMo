// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;

namespace AiMo.Compile.Compilation
{
    /// <summary>无 UI 编译核心的产物:成功与否 + 诊断 + 已发射的程序集镜像(失败为 null)。</summary>
    public sealed class CompilationArtifact
    {
        CompilationArtifact(bool succeeded, string assemblyName, byte[]? image, string[] diagnostics)
        {
            Succeeded = succeeded;
            AssemblyName = assemblyName ?? "";
            Image = image;
            Diagnostics = diagnostics ?? Array.Empty<string>();
        }

        public bool Succeeded { get; }
        public string AssemblyName { get; }
        public byte[]? Image { get; }
        public string[] Diagnostics { get; }

        public static CompilationArtifact Success(string assemblyName, byte[] image, string[] diagnostics)
        {
            return new CompilationArtifact(true, assemblyName, image, diagnostics);
        }

        public static CompilationArtifact Failure(string assemblyName, string[] diagnostics)
        {
            return new CompilationArtifact(false, assemblyName, null, diagnostics);
        }
    }
}
