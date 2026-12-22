// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Security.Cryptography;
using System.Text;
using AiMo.Common.Execution;

namespace AiMo.Compile.CodeScripts
{
    /// <summary>
    /// A multi-file C# code package on the existing CSharpCode lane (design-workflow 3.4).
    ///
    /// Build boundary: the entry keeps the ordinary AiMo script contract (parsed into <see cref="ScriptSource"/>,
    /// wrapped by the same templates and run by the same host executor); every other package file is its own
    /// Roslyn syntax tree carrying its package path, compiled into the same assembly with the host-reported
    /// reference set. Nothing is concatenated, restored from NuGet, or taken from project files. External
    /// references remain exactly the entry script's <c>#r</c> directives, i.e. the host environment.
    /// </summary>
    public sealed class CodePackageScript : ICompilerScript
    {
        /// <summary>Syntax-tree path prefix; keeps package files distinct from the generated entry unit.</summary>
        public const string PathPrefix = "package/";

        readonly ScriptSource entry;
        readonly CodePackageSourceFile[] files;

        public CodePackageScript(ScriptSource entry, CodePackageSourceFile[] files)
        {
            this.entry = entry ?? throw new ArgumentNullException(nameof(entry));
            if (files == null || files.Length == 0) throw new ArgumentException("A code package needs at least one support file.", nameof(files));
            if (entry.ScriptsMode != Mode.ScriptComplileMode.RhinoScript)
                throw new ArgumentException("Code packages are supported on the Rhino CSharpCode lane only.", nameof(entry));
            this.files = files.Select(file => new CodePackageSourceFile { Path = file.Path, Content = file.Content }).ToArray();
        }

        public ScriptSource Entry => entry;

        public IReadOnlyList<CodePackageSourceFile> Files => files;

        public string GetScriptHash()
        {
            var builder = new StringBuilder(entry.GetScriptHash());
            foreach (CodePackageSourceFile file in files)
            {
                builder.Append('\n').Append(file.Path.Length).Append(':').Append(file.Path).Append(':')
                    .Append(Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(file.Content))));
            }
            return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(builder.ToString())));
        }

        public string GetReferenceExistedChangedHash() => entry.GetReferenceExistedChangedHash();

        public CompileCodeUnit[] GetCodeForCompiler() =>
            ((ICompilerScript)entry).GetCodeForCompiler()
                .Concat(files.Select(file => new CompileCodeUnit(file.Content, PathPrefix + file.Path)))
                .ToArray();

        public string[] GetReferenceAssemblies() => ((ICompilerScript)entry).GetReferenceAssemblies();

        public void OnCompileSuccess(CompiledResult result) => ((ICompilerScript)entry).OnCompileSuccess(result);
    }
}
