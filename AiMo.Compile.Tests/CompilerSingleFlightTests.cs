// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Threading;
using System.Threading.Tasks;
using Xunit;
using AiMo.Compile;
using AiMo.Compile.Mode;
using AiMo.Compile.Scripts;

namespace AiMo.Compile.Tests
{
    /// <summary>
    /// 单飞不得把**发起者的取消**传染给等待者(块 C 3.4 的边界)。
    ///
    /// 同键并发时只有第一个真的去编译。它一被取消,其余人拿到的就是一个自己从没要求过的
    /// <c>OperationCanceledException</c> —— 于是一次无关的取消会把另一次完全健康的运行报成"已取消"。
    /// 一进程一调用时这不存在;常驻 router 里"两条请求带着同一段代码"是常态。
    /// </summary>
    public class CompilerSingleFlightTests
    {
        const string RhinoCode = """
using AiMoCore;

public class Script_Instance : CSharpScriptInstance
{
    public override ScriptReturnValue Main()
    {
        Print("single flight probe");
        return true;
    }
}
""";

        static ICompilerScript Script() =>
            SkillCodeParser.Parse(RhinoCode, ScriptComplileMode.RhinoScript, "", "", "", langInCN: true);

        static CompilationContext Context() =>
            new CompilationContext("single-flight-host", Array.Empty<string>(), langInCN: true);

        [Fact]
        public async Task AWaiterSurvivesTheInitiatorsCancellation()
        {
            var cache = new CompilationCache();
            var store = new CompilationArtifactStore(
                System.IO.Path.Combine(System.IO.Path.GetTempPath(), $"aimo-sf-{Guid.NewGuid():N}"));
            var compiler = new RhinoScriptsCompiler(cache, store);

            ICompilerScript script = Script();
            CompilationContext context = Context();
            CompilationCacheKey key = CompilationCacheKey.Create(
                context, ScriptComplileMode.RhinoScript, script.GetCodeForCompiler(), script.GetReferenceAssemblies());

            // 占住单飞位:这一条代表"另一个请求正在编译同一段代码"。
            var initiator = new TaskCompletionSource<CompilationCacheEntry>(
                TaskCreationOptions.RunContinuationsAsynchronously);
            Task<CompilationCacheEntry> occupied = cache.GetOrAddAsync(key, () => initiator.Task);

            // 我们是等待者。自己的令牌完全健康。
            Task<CompilationLease> waiter = compiler.CompileAsync(script, context, CancellationToken.None);

            initiator.SetCanceled();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => occupied);

            // 等待者必须自己重来一次并拿到一个结果 —— 成功或编译失败都行,唯独不能是"被取消"。
            CompilationLease lease = await waiter;
            lease.Dispose();
        }

        /// <summary>自己的令牌被取消时**必须**抛出 —— 重试逻辑不得把真正的取消也吞掉。</summary>
        [Fact]
        public async Task TheCallersOwnCancellationStillPropagates()
        {
            var compiler = new RhinoScriptsCompiler(
                new CompilationCache(),
                new CompilationArtifactStore(
                    System.IO.Path.Combine(System.IO.Path.GetTempPath(), $"aimo-sf-{Guid.NewGuid():N}")));

            using var cancelled = new CancellationTokenSource();
            cancelled.Cancel();

            await Assert.ThrowsAnyAsync<OperationCanceledException>(
                () => compiler.CompileAsync(Script(), Context(), cancelled.Token));
        }
    }
}
