// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Paths;
using AiMo.Compile.Mode;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.Emit;
using System.Text;
using System.Text.RegularExpressions;

namespace AiMo.Compile
{
    /// <summary>
    /// 基于 Roslyn 的脚本编译器。**一个实例服务任意多个宿主**:宿主身份由每次调用传入的
    /// <see cref="CompilationContext"/> 给出,不再在构造时定死 —— 常驻进程里同时面对 Rhino 与 GH,
    /// 「一个编译器绑一个宿主」会退化成「每次请求新建一个编译器」,缓存与产物归属也就无从共享。
    ///
    /// 缓存(有界、有过期、每键单飞)与产物回收(按组、凭据制)由构造时注入的两个协作者承担,
    /// 编译器本身不持有任何可变状态。
    /// </summary>
    public sealed class RhinoScriptsCompiler
    {
        readonly CompilationCache cache;
        readonly CompilationArtifactStore artifacts;

        public RhinoScriptsCompiler()
            : this(new CompilationCache(), new CompilationArtifactStore(PathManager.TempDllFolder))
        {
        }

        public RhinoScriptsCompiler(CompilationCache cache, CompilationArtifactStore artifacts)
        {
            this.cache = cache ?? throw new ArgumentNullException(nameof(cache));
            this.artifacts = artifacts ?? throw new ArgumentNullException(nameof(artifacts));

            // 缓存淘汰即「缓存这一路的引用没了」。事件带上条目本身,才能从产物路径反推出组 ——
            // 只给键就得在编译器里另维护一张 键→组 的表,而那张表自己又需要一套淘汰纪律。
            cache.Evicted += (_, entry) =>
            {
                if (!entry.IsFailure) artifacts.OnCacheEvicted(GroupOf(entry.Result));
            };
        }

        public CompilationCache Cache => cache;

        public CompilationArtifactStore Artifacts => artifacts;

        /// <summary>本次编译可见的全部引用:宿主上下文给的默认集 + 脚本自带的外部程序集。</summary>
        public MetadataReference[] GetAllReference(ICompilerScript scriptSource, CompilationContext context)
        {
            ArgumentNullException.ThrowIfNull(scriptSource);
            ArgumentNullException.ThrowIfNull(context);

            HashSet<MetadataReference> references = ReferenceAssemblis.GetDefaultAssemblies(context).ToHashSet();
            foreach (string file in scriptSource.GetReferenceAssemblies())
            {
                if (System.IO.File.Exists(file))
                {
                    references.Add(ReferenceAssemblis.CreateMetadataReference(file));
                }
            }
            return references.ToArray();
        }

        /// <summary>
        /// 编译脚本,返回**产物引用凭据**。
        ///
        /// 返回凭据而非裸路径是刻意的:DLL 路径进入执行请求之前必须先有人为它负责,
        /// 否则回收器无从知道「这个文件正要被装载」,而按龄删除恰恰会在慢启动的宿主上踩中。
        /// 编译失败同样返回凭据(<see cref="CompilationLease.Succeeded"/> 为 false,诊断在
        /// <see cref="CompilationLease.Diagnostics"/>)—— 失败是一个值,不是异常。
        /// 取消则抛 <see cref="OperationCanceledException"/>,且**不留缓存条目、不留半成品**。
        /// </summary>
        public async Task<CompilationLease> CompileAsync(
            ICompilerScript scriptSource, CompilationContext context, CancellationToken cancellationToken)
        {
            ArgumentNullException.ThrowIfNull(scriptSource);
            ArgumentNullException.ThrowIfNull(context);

            CompileCodeUnit[] sources = scriptSource.GetCodeForCompiler();
            string[] externalReferences = scriptSource.GetReferenceAssemblies();

            // 键含宿主身份、语言与**引用程序集的内容指纹**。先前只有「脚本哈希 + 引用路径是否存在」:
            // 换一个宿主、切一次语言、或替换一个路径/长度/时间戳都不变的程序集,都命中同一条陈旧记录。
            // 一进程一调用时缓存活一次就死,所以这些从未暴露;常驻进程里全都会发生。
            CompilationCacheKey key = CompilationCacheKey.Create(
                context, ModeOf(scriptSource), sources, externalReferences, cancellationToken);

            // 拿到条目与拿到凭据之间有一道缝:期间条目可能被容量淘汰、产物可能被清扫删掉。
            // 凭据取不到就说明命中的是一条已经作废的记录 —— 丢掉它,重编一次,而不是把一个
            // 不存在的 DLL 路径交给宿主。
            for (int attempt = 1; ; attempt++)
            {
                bool emitted = false;
                CompilationCacheEntry entry = await CompileWithSingleFlightAsync(
                    key, scriptSource, context, sources, () => emitted = true, cancellationToken).ConfigureAwait(false);

                if (entry.IsFailure)
                {
                    CompilationLease failure = CompilationLease.Failed(entry.Diagnostics);
                    failure.ServedFromCache = !emitted;
                    return failure;
                }
                if (artifacts.TryAcquire(entry.Result, out CompilationLease lease))
                {
                    lease.ServedFromCache = !emitted;
                    return lease;
                }

                cache.Invalidate(key, entry);
                if (attempt >= MaxAcquireAttempts)
                {
                    return CompilationLease.Failed(
                        "Compilation artifacts were reclaimed before they could be leased; the compiler kept losing the race.");
                }
            }
        }

        /// <summary>
        /// 重编上限。这道循环挡的是「刚编完就被回收」的竞态,而竞态天然会自己消解;
        /// 无界重试则会把一个已经病了的回收器变成一个满负荷空转的编译器。
        /// </summary>
        const int MaxAcquireAttempts = 3;

        /// <summary>
        /// 单飞会把**发起者的取消**传染给所有等待者:同键并发时只有第一个真的去编译,
        /// 它一被取消,其余人拿到的就是一个自己从没要求过的 <c>OperationCanceledException</c>。
        /// 一进程一调用时这不存在;常驻 router 里两条请求带着同一段代码是常态。
        ///
        /// 于是:自己的令牌没被取消,就再试一次 —— 此时单飞记录已被清掉,重试要么命中新缓存,
        /// 要么由自己发起一次真正的编译。重试**有界**,免得两个互相取消的请求把对方钉在这里。
        /// </summary>
        async Task<CompilationCacheEntry> CompileWithSingleFlightAsync(
            CompilationCacheKey key,
            ICompilerScript scriptSource,
            CompilationContext context,
            CompileCodeUnit[] sources,
            Action onEmit,
            CancellationToken cancellationToken)
        {
            const int MaxAttempts = 3;

            for (int attempt = 1; ; attempt++)
            {
                try
                {
                    return await cache.GetOrAddAsync(key, () =>
                    {
                        onEmit();
                        return EmitAsync(scriptSource, context, sources, cancellationToken);
                    }).ConfigureAwait(false);
                }
                catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested
                                                         && attempt < MaxAttempts)
                {
                }
            }
        }

        /// <summary>
        /// 真正的一次编译。CPU 密集,故整体经 <see cref="Task.Run"/> 让出调用线程 ——
        /// 常驻 router 的派发线程被一次大编译占住,等价于整个进程在这段时间里失聪。
        /// </summary>
        Task<CompilationCacheEntry> EmitAsync(
            ICompilerScript scriptSource,
            CompilationContext context,
            CompileCodeUnit[] sources,
            CancellationToken cancellationToken)
        {
            return Task.Run(() =>
            {
                var errors = new StringBuilder();
                MetadataReference[] references = GetAllReference(scriptSource, context);
                cancellationToken.ThrowIfCancellationRequested();

                CompiledResult result = CompileByRoslyn(sources, references, errors, context.LangInCN, cancellationToken);
                if (result.IsUnset)
                {
                    return new CompilationCacheEntry(result, errors.ToString());
                }

                try
                {
                    // 产物在被任何人看见之前先登记进回收器,并由缓存持住第一条引用。
                    // 顺序不能反:先暴露路径再登记,中间那一瞬产物是"未被跟踪的孤儿"。
                    artifacts.Register(result, cacheReferenced: true).Dispose();
                    scriptSource.OnCompileSuccess(result);

                    cancellationToken.ThrowIfCancellationRequested();
                    return new CompilationCacheEntry(result, "");
                }
                catch
                {
                    // 缓存引用已经打上,但这条记录**永远不会进缓存**了 —— 于是也永远等不到一次淘汰事件
                    // 来把那个引用清掉,这一组会在常驻进程里不可回收地留到进程结束。
                    // 边界:取消发生在 Emit 成功之后,或 OnCompileSuccess 写伴生文件时抛。
                    artifacts.DiscardPartial(result.DllPath);
                    throw;
                }
            }, cancellationToken);
        }

        /// <summary>
        /// 编译模式与语言都参与缓存键。语言之所以要参与:只读模板块的文字随语言而变,
        /// 而它们**会被编译进产物** —— 切完语言重编同一段代码若命中旧键,拿到的就是上一种语言的 DLL。
        /// </summary>
        static ScriptComplileMode ModeOf(ICompilerScript scriptSource) =>
            scriptSource is CodeScripts.ScriptSource source ? source.ScriptsMode : ScriptComplileMode.ExternalAssemblies;

        static string GroupOf(CompiledResult result) =>
            System.IO.Path.GetFileNameWithoutExtension(result.DllPath) ?? "";

        /// <summary>将 Diagnostic 转为用户可读文本。</summary>
        static string GetErrorString(Diagnostic diagnostic)
        {
            int lineNo = diagnostic.Location.GetLineSpan().StartLinePosition.Line + 1;
            string errorString = $"[{diagnostic.Id}] Line {lineNo}: {diagnostic.GetMessage()}";
            if (!string.IsNullOrEmpty(diagnostic.Location?.SourceTree?.FilePath))
            {
                errorString += $" (from: {diagnostic.Location.SourceTree.FilePath})";
            }
            string removed = RemovedApiHint(diagnostic.GetMessage());
            if (removed != null)
            {
                errorString += " " + removed;
            }
            return errorString;
        }

        /// <summary>
        /// Loop 功能已整体移除(openspec change aimo-legacy-purge-and-broker-retirement)。
        /// 裸 CS0103 只会说「名称 LoopOn 不存在」,用户无从判断是自己拼错了还是 AiMo 删掉了它 ——
        /// 这里把答案直接补在诊断后面。
        /// 放在诊断汇聚点而不是编辑器的 <c>Utils.PreCheck</c>:后者只在 WPF 路径上跑,
        /// Router 提交的脚本根本不经过它,提示会漏掉一半用户。
        /// </summary>
        static string RemovedApiHint(string message)
        {
            Match match = RemovedApiPattern.Match(message ?? "");
            return match.Success
                ? $"AiMo: '{match.Value}' was removed together with the Loop feature and is no longer available to scripts."
                : null;
        }

        static readonly Regex RemovedApiPattern =
            new Regex(@"\b(LoopOn|LoopOff|OnLoop|Loop|Sleep)\b", RegexOptions.Compiled);

        /// <summary>
        /// 使用 Roslyn 编译并输出 DLL/PDB。每个可能长时间运行的阶段之前都观察一次令牌:
        /// 解析、语法诊断、语义诊断、发射。取消时半成品**立即删除**,不等回收器 ——
        /// 一个半写的 DLL 留在目录里,下一轮孤儿清扫看到的是"未跟踪但很新"的组,于是它会活满 24 小时。
        /// </summary>
        CompiledResult CompileByRoslyn(
            CompileCodeUnit[] sources,
            MetadataReference[] metadataReferences,
            StringBuilder errors,
            bool langInCN,
            CancellationToken cancellationToken)
        {
            if (sources.Length == 0)
            {
                errors.AppendLine("source is empty");
                return CompiledResult.Unset;
            }

            cancellationToken.ThrowIfCancellationRequested();
            var parseOptions = new CSharpParseOptions(LanguageVersion.LatestMajor);
            SyntaxTree[] syntaxTrees = sources
                .Select(unit => CSharpSyntaxTree.ParseText(
                    unit.Content, options: parseOptions, path: unit.FilePath, Encoding.UTF8, cancellationToken))
                .ToArray();

            bool ok = true;
            foreach (SyntaxTree syntaxTree in syntaxTrees)
            {
                foreach (Diagnostic error in syntaxTree.GetDiagnostics(cancellationToken).Where(IsError))
                {
                    errors.AppendLine(GetErrorString(error));
                    ok = false;
                }
            }
            if (!ok) return Failed(errors, langInCN);

            PathManager.GetTempDllPath(out string fileName, out string dllPath, out string pdbPath);
            var compilationOptions = new CSharpCompilationOptions(
                OutputKind.DynamicallyLinkedLibrary,
                optimizationLevel: OptimizationLevel.Debug,
                scriptClassName: "Script_Instance");
            CSharpCompilation compilation = CSharpCompilation.Create(
                fileName, syntaxTrees, metadataReferences, compilationOptions);

            foreach (Diagnostic error in compilation.GetDiagnostics(cancellationToken).Where(IsError))
            {
                errors.AppendLine(GetErrorString(error));
                ok = false;
            }
            if (!ok) return Failed(errors, langInCN);

            try
            {
                cancellationToken.ThrowIfCancellationRequested();
                EmitResult emitted = compilation.Emit(dllPath, pdbPath: pdbPath, cancellationToken: cancellationToken);
                if (emitted.Success)
                {
                    return new CompiledResult(dllPath, pdbPath);
                }
                foreach (Diagnostic error in emitted.Diagnostics)
                {
                    errors.AppendLine(GetErrorString(error));
                }
            }
            catch (OperationCanceledException)
            {
                artifacts.DiscardPartial(dllPath);
                throw;
            }

            artifacts.DiscardPartial(dllPath);
            return Failed(errors, langInCN);
        }

        static bool IsError(Diagnostic diagnostic) => diagnostic.Severity == DiagnosticSeverity.Error;

        /// <summary>
        /// 诊断的语言取自**本次请求**,不读进程全局语言标志 ——
        /// 常驻进程里两个并发请求可以各选各的语言,而全局标志只有一个。
        /// </summary>
        static CompiledResult Failed(StringBuilder errors, bool langInCN)
        {
            errors.Insert(0, (langInCN ? "编译错误：" : "Compile Error:") + Environment.NewLine);
            return CompiledResult.Unset;
        }
    }
}
