// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Compile;

namespace AiMo.Router.Core.Abstractions
{
    /// <summary>
    /// 编译一个脚本,交回**产物引用凭据**。
    ///
    /// 返回凭据而非裸路径是这条接口存在的全部理由:DLL 路径进入执行请求之前必须先有人为它负责,
    /// 否则回收器无从知道「这个文件正要被装载」。测试用假编译器时同样受这条约束,
    /// 于是「忘了持凭据」这类缺陷在无宿主环境里就能被证伪。
    /// </summary>
    public interface IScriptCompiler
    {
        Task<CompilationLease> CompileAsync(
            ICompilerScript script, CompilationContext context, CancellationToken cancellationToken);
    }

    /// <summary>把仓内既有的 Roslyn 编译器接到核心的编译缝上。</summary>
    public sealed class RoslynScriptCompiler : IScriptCompiler
    {
        readonly RhinoScriptsCompiler compiler;

        public RoslynScriptCompiler(RhinoScriptsCompiler compiler)
        {
            this.compiler = compiler ?? throw new ArgumentNullException(nameof(compiler));
        }

        public CompilationArtifactStore Artifacts => compiler.Artifacts;

        public CompilationCache Cache => compiler.Cache;

        public Task<CompilationLease> CompileAsync(
            ICompilerScript script, CompilationContext context, CancellationToken cancellationToken) =>
            compiler.CompileAsync(script, context, cancellationToken);
    }
}
