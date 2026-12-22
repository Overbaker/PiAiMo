// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using CsCheck;
using Xunit;
using AiMo.Common.Execution;
using AiMo.Rhino.Pipeline;
using AiMo.TestSupport;

namespace AiMo.Concurrency.Tests
{
    /// <summary>
    /// 「执行路径绝不落 `RhinoDoc.ActiveDoc`」的守卫(task 8.1 / 3.3b / 4.2,PBT **P10 ActiveDoc 独立性**)。
    ///
    /// 教训:此前 `RhinoDocumentResolverTests` 全绿,却掩盖了 `RhinoExecutor` 在调用点回落 ActiveDoc ——
    /// **纯核 seam + PBT 只证明了 seam 自己正确,不证明调用方用了它**。所以这里两层都要:
    /// (1) 行为层:未指定目标时解析结果**不可用**,调用方无法从中取出任何文档;
    /// (2) 源码层:执行路径文件里不得出现 `RhinoDoc.ActiveDoc`(剥注释后扫,措辞规避无效)。
    /// </summary>
    public class TargetIsolationGuardTests
    {
        // ---- (1) 行为层:没有显式目标就拿不到文档 ----

        [Fact]
        public void UnspecifiedTarget_IsNeverResolvable_AndMapsToTargetInfoMissing()
        {
            RhinoDocumentResolution resolution =
                RhinoDocumentResolver.Capture(Guid.Empty, new FakeDocumentSource(Array.Empty<Guid>()));

            // IsResolved 是调用方取文档的唯一闸门:未指定必须过不去,否则回落就有了可乘之机。
            Assert.False(resolution.IsResolved);
            Assert.Equal(RhinoDocumentResolutionStatus.TargetNotSpecified, resolution.Status);
            Assert.Equal(SkillErrorCodes.TargetInfoMissing, resolution.ToErrorCode());
        }

        [Fact]
        public void MalformedResolvedResult_WithEmptyId_DoesNotPassTheGate()
        {
            // 构造函数是公开的:直接造一个 Resolved + Guid.Empty 的畸形结果,闸门必须仍然关着,
            // 否则调用方会拿空 id 去 Find(),而 Find(Guid.Empty) 返回 null → 又退化成"没有目标"。
            var malformed = new RhinoDocumentResolution(RhinoDocumentResolutionStatus.Resolved, Guid.Empty);
            Assert.False(malformed.IsResolved);
        }

        [Fact]
        public void EveryOutcome_IsEitherTheRequestedDocument_OrANonEmptyErrorCode()
        {
            // 任意打开文档集合 + 任意请求 id:要么命中**请求的那一个**,要么给出非空稳定错误码。
            // 「既不命中、错误码又为空」会让调用方无话可说、只能默默继续 —— 那正是回落的温床。
            (
                from requested in Gen.Guid
                from others in Gen.Guid.Array[0, 4]
                from requestedIsOpen in Gen.Bool
                select (requested, others, requestedIsOpen)
            ).Sample(input =>
            {
                var open = new List<Guid>(input.others);
                if (input.requestedIsOpen)
                {
                    open.Add(input.requested);
                }

                RhinoDocumentResolution resolution =
                    RhinoDocumentResolver.Capture(input.requested, new FakeDocumentSource(open));

                if (resolution.IsResolved)
                {
                    // 命中只可能是请求的那一个,且请求必须非空 —— 不存在"替补"文档。
                    return resolution.DocumentId == input.requested
                        && input.requested != Guid.Empty
                        && resolution.ToErrorCode().Length == 0;
                }
                return resolution.ToErrorCode().Length > 0;
            }, iter: 300);
        }

        sealed class FakeDocumentSource : IRhinoDocumentSource
        {
            readonly HashSet<Guid> open;

            public FakeDocumentSource(IEnumerable<Guid> open) => this.open = new HashSet<Guid>(open);

            public bool IsOpen(Guid documentId) => open.Contains(documentId);
        }

        // ---- (2) 源码层:执行路径不得直接碰 ActiveDoc ----

        /// <summary>
        /// 驱动 skill run 的执行路径文件。这些文件里出现 `RhinoDoc.ActiveDoc` 即意味着目标可能漂移。
        /// 预览/截屏/用户脚本 API 里的 ActiveDoc 属另一范畴(不决定 run 打在哪个文档上),不在此列。
        /// </summary>
        static readonly string[] ExecutionPathFiles =
        {
            "Rhino/Main/RhinoExecutor.cs",
            "Rhino/Pipeline/RhinoDocumentResolver.cs",
            "Rhino/Pipeline/SessionHost.cs",
            "Rhino/Pipeline/PipeServer.cs",
            // 脚本体的几何/视图 helper:这里才是几何真正落盘的地方,一律走注入的 TargetDoc。
            // Bake 与目标文档三件套已合进宿主共享核 —— 不变量搬家了,守卫跟着搬,否则它会守着一个空位。
            "Core/ScriptInstance/ScriptInstanceBase.cs",
            "Core/ScriptInstance/ScriptInstanceBase_Bake.cs",
            "Rhino/ScriptInstance/CSharpInstance_Preview.cs",
            "Rhino/ScriptInstance/CSharpInstance_Select.cs",
            "Rhino/ScriptInstance/CSharpScriptInstance.cs",
            "Rhino/ScriptInstance/CSharpInstance_Link.cs",
            // Link 系列同为脚本侧 API:脚本经 Link() 取用户拾取的对象,必须落在同一目标文档。
            "Rhino/ScriptInstance/LinkSelect/LinkedItemBase.cs",
            "Rhino/ScriptInstance/LinkSelect/LinkedOneItem.cs",
            "Rhino/ScriptInstance/LinkSelect/LinkedMultipleItem.cs",
            "Rhino/ScriptInstance/LinkSelect/LinkedSelectForm.cs",
            "Rhino/ScriptInstance/LinkSelect/Linker.cs",
            // 完整传递路径(task 8.1e):目标从命令入口一路传到脚本宿主与预览,中途任何一处读 ActiveDoc
            // 都会让「解析出的目标」与「实际动手的文档」分叉。
            "Rhino/Main/CSharpScriptCommand.cs",
            "Rhino/Main/AimoStartExternal.cs",
            "Rhino/Main/RhinoScriptHost.cs",
            "Rhino/Preview/Previewer.cs",
            "Rhino/Preview/MouseClick.cs",
        };

        /// <summary>
        /// 目标只能从**一个**地方进入系统:会话创建时的显式捕获。这里断言该捕获点恰好一处、且就在
        /// `CaptureSessionTargetDocument` 内 —— 全盘禁止 ActiveDoc 会逼出规避写法,而放任它扩散
        /// 就等于把删掉的回落又养回来。所以不是禁止,是**钉死唯一入口**。
        /// </summary>
        [Fact]
        public void ActiveDocEntersTheSystemAtExactlyOneCapturePoint()
        {
            string path = RepoLayout.Resolve("Rhino/Pipeline/RhinoDocumentSource.cs");
            string code = StripComments(File.ReadAllText(path));

            int occurrences = CountOccurrences(code, "RhinoDoc.ActiveDoc");
            Assert.True(occurrences == 1, $"Expected exactly one ActiveDoc capture point, found {occurrences}.");

            int captureStart = code.IndexOf("CaptureSessionTargetDocument", StringComparison.Ordinal);
            Assert.True(captureStart >= 0, "The single capture point must live in CaptureSessionTargetDocument.");
            Assert.True(
                code.IndexOf("RhinoDoc.ActiveDoc", StringComparison.Ordinal) > captureStart,
                "ActiveDoc must only be read inside CaptureSessionTargetDocument.");
        }

        /// <summary>
        /// **两棵** ScriptInstance 树都不得直读 ActiveDoc(task 4.2)。
        ///
        /// 用目录遍历而不是文件清单:清单挡不住「新增一个文件」这种最常见的引入方式 ——
        /// 新文件不在清单里,守卫照样全绿,而几何已经烘焙到别人的文档上了。
        /// GH 侧尤其要紧:GH 的目标是画布,但 Bake 落的是 Rhino 文档,两者不是同一个东西。
        /// </summary>
        [Theory]
        [InlineData("Rhino/ScriptInstance")]
        [InlineData("Grasshopper/ScriptInstance")]
        public void NeitherScriptInstanceTree_ReadsTheActiveDocument(string tree)
        {
            string root = RepoLayout.Resolve(tree);
            Assert.True(Directory.Exists(root), $"Missing ScriptInstance tree: {tree}");

            string[] offenders = ProductionSources(tree)
                .Where(path => StripComments(File.ReadAllText(path))
                    .Contains("RhinoDoc.ActiveDoc", StringComparison.Ordinal))
                .Select(path => Path.GetRelativePath(RepoRoot, path).Replace('\\', '/'))
                .ToArray();

            Assert.True(offenders.Length == 0,
                $"{tree} reads RhinoDoc.ActiveDoc (use the injected TargetDoc): " + string.Join(", ", offenders));
        }

        /// <summary>
        /// GH lane 的捕获点同样恰好一处,且就在 <c>CaptureSessionTargetDocument</c> 内 ——
        /// 与 Rhino 侧同形。两条 lane 的规则若不一样,松的那条就是整个系统的下限。
        /// </summary>
        [Fact]
        public void TheGrasshopperLane_CapturesTheActiveDocumentAtExactlyOnePoint()
        {
            string[] offenders = ProductionSources(RepoLayout.DirectoryName(RepoProject.Grasshopper))
                .Where(path => StripComments(File.ReadAllText(path))
                    .Contains("RhinoDoc.ActiveDoc", StringComparison.Ordinal))
                .Select(path => Path.GetRelativePath(RepoRoot, path).Replace('\\', '/'))
                .ToArray();

            // 截屏 helper 与 Rhino 侧 RhinoBridgeInfo 同属另一范畴:它给编辑器取缩略图,
            // **不决定任何 run 打在哪个文档上**。列在这里是为了让这个例外是一个决定,而不是一次疏漏 ——
            // 清单只可缩短,新增任何一条都会让本测试失败。
            Assert.Equal(
                new[]
                {
                    RepoLayout.ToPhysical("Grasshopper/Pipeline/GhRhinoDocumentSource.cs"),
                    RepoLayout.ToPhysical("Grasshopper/Pipeline/GrasshopperBridgeInfo.cs"),
                },
                offenders.OrderBy(x => x, StringComparer.Ordinal).ToArray());

            string code = StripComments(File.ReadAllText(
                RepoLayout.Resolve("Grasshopper/Pipeline/GhRhinoDocumentSource.cs")));
            Assert.Equal(1, CountOccurrences(code, "RhinoDoc.ActiveDoc"));
            Assert.True(
                code.IndexOf("RhinoDoc.ActiveDoc", StringComparison.Ordinal)
                    > code.IndexOf("CaptureSessionTargetDocument", StringComparison.Ordinal),
                "ActiveDoc must only be read inside CaptureSessionTargetDocument.");
            Assert.Contains("RhinoDocumentIdentityMap.Shared", code, StringComparison.Ordinal);
        }

        /// <summary>
        /// 管道可达的代码不得裸调 <c>RhinoApp.InvokeAndWait</c>(task 12.3)。
        ///
        /// 那个原语的等待状态归宿主管,**两个并发请求就足以把 UI 委托队列永久堵死** ——
        /// 真机栈:`Thread.Sleep` ← `InvokeAndWait` ← `CreateSession`,而 UI 线程本身空闲;
        /// 此后每个请求都排在它后面,控制管道失聪且不自愈。一律走 `UiDispatcher`
        /// (投递 + 自持完成源),并发安全性就不再依赖宿主实现。
        ///
        /// 脚本侧 API(LinkSelect)不在此列:它们已在一次执行内、本就跑在 UI 线程上。
        /// </summary>
        [Fact]
        public void PipeReachableCode_NeverCallsInvokeAndWaitDirectly()
        {
            string[] offenders = ProductionSources(RepoLayout.DirectoryName(RepoProject.Rhino)).Concat(ProductionSources(RepoLayout.DirectoryName(RepoProject.Grasshopper)))
                .Where(path => !path.Replace('\\', '/').Contains("/ScriptInstance/", StringComparison.Ordinal))
                .Where(path => StripComments(File.ReadAllText(path))
                    .Contains("RhinoApp.InvokeAndWait", StringComparison.Ordinal))
                .Select(path => Path.GetRelativePath(RepoRoot, path).Replace('\\', '/'))
                .ToArray();

            Assert.True(offenders.Length == 0,
                "Calls RhinoApp.InvokeAndWait directly (use RhinoUiThread/GhUiThread.Dispatcher): "
                    + string.Join(", ", offenders));
        }

        /// <summary>
        /// 会话身份只能活在进程内存里(task 8.1g)。写文档用户文本会把文档标记为已修改、随保存持久化、
        /// 经"另存为"复制成两个同 id 的文档,而且不可靠撤销 —— 开个 skill 会话就让用户碰上保存提示。
        /// 不用维护文件清单(维护清单必然漂移,见 MemberData 的教训),整棵生产树扫:
        /// 将来块F 真要落持久绑定,这条会红,逼出一次显式的持久化策略决定,而不是顺手写下去。
        /// </summary>
        [Fact]
        public void SessionIdentity_NeverWritesDocumentUserText()
        {
            foreach (string path in ProductionSources(RepoLayout.DirectoryName(RepoProject.Rhino)))
            {
                // 连 `.Strings` 一起禁:只挡 `Strings.SetString` 的话,`var t = doc.Strings; t.SetString(…)`
                // 就能绕过去,而文档照样被弄脏 —— 那又是个「看起来在守、其实没守」的守卫。
                // 现在整棵树零命中,所以禁整个表面不误伤;真要读写文档用户文本,得先让这条红、再作显式决定。
                Assert.DoesNotContain(".Strings", StripComments(File.ReadAllText(path)), StringComparison.Ordinal);
            }
        }

        /// <summary>
        /// 目标身份的映射必须**进程内共享**。捕获点(SessionHost)与执行点(RhinoExecutor)各自
        /// `new RhinoDocumentSource()`,一旦退化成每实例一份,捕获到的 id 在执行侧就查不到 ——
        /// 每个 skill run 都以 TargetChanged 失败,而纯核单测依然全绿。
        /// </summary>
        [Fact]
        public void DocumentSource_UsesTheSharedIdentityMap()
        {
            string code = StripComments(File.ReadAllText(
                RepoLayout.Resolve("Rhino/Pipeline/RhinoDocumentSource.cs")));

            Assert.Contains("RhinoDocumentIdentityMap.Shared", code, StringComparison.Ordinal);
            Assert.DoesNotContain("new RhinoDocumentIdentityMap(", code, StringComparison.Ordinal);
        }

        /// <summary>
        /// 没有文档可对齐时,必须在**分配 PipeServer 之前**就拒绝(task 8.1h)。顺序反了会话就建成功了,
        /// 一路拉起 AiMoWindows,直到第一次执行才失败 —— 用户要等一整轮才知道压根没开文档。
        /// </summary>
        [Fact]
        public void SessionCreation_RejectsMissingTarget_BeforeAllocatingAPipeServer()
        {
            string code = StripComments(File.ReadAllText(
                RepoLayout.Resolve("Rhino/Pipeline/SessionHost.cs")));

            int rejection = code.IndexOf("targetDocumentId == Guid.Empty", StringComparison.Ordinal);
            int allocation = code.IndexOf("new PipeServer(", StringComparison.Ordinal);

            Assert.True(rejection >= 0, "CreateSession must reject a missing target document.");
            Assert.True(allocation >= 0, "CreateSession must still allocate the PipeServer.");
            Assert.True(rejection < allocation, "The rejection must come before the PipeServer is allocated.");
        }

        /// <summary>
        /// 命令回调必须凭「武装窗口 + 文档相符」认领,而不是凭「本 run 还没执行过」(task 8.1b)。
        /// 纯核 PBT 只证明闩自己对;这里证明**调用点真的用了它**,且窗口恰好包住那次 ExecuteCommand ——
        /// 武装晚于命令,或忘记关窗,闩就形同虚设。
        /// 注:这是按 token 与文本顺序扫的源码守卫,把执行逻辑抽进 helper 会让它失效 —— 那时请连同本守卫一起改。
        /// </summary>
        [Fact]
        public void CommandCallback_IsClaimedByDocument_NotMerelyByBeingUnexecuted()
        {
            string executor = StripComments(File.ReadAllText(
                RepoLayout.Resolve("Rhino/Main/RhinoExecutor.cs")));
            string host = StripComments(File.ReadAllText(
                RepoLayout.Resolve("Rhino/Main/RhinoScriptHost.cs")));

            int arm = executor.IndexOf("Arming.Arm(", StringComparison.Ordinal);
            int execute = executor.IndexOf("RhinoApp.ExecuteCommand(", StringComparison.Ordinal);
            int disarm = executor.IndexOf("Arming.Disarm(", StringComparison.Ordinal);

            Assert.True(arm >= 0, "The run session must be armed before its command runs.");
            Assert.True(execute >= 0, "The executor must still trigger the script command.");
            Assert.True(disarm >= 0, "The arming window must be closed once the command returns.");
            Assert.True(arm < execute, "Arming must happen before the command is executed.");
            Assert.True(execute < disarm, "Disarming must happen after the command returns.");

            Assert.Contains("Arming.TryClaim(", host, StringComparison.Ordinal);
            // 准入必须走那条**唯一**成文规则,不能在调用点重新手搓一套条件。
            Assert.Contains("CommandCallbackPolicy.Decide(", host, StringComparison.Ordinal);
            // 旧凭据不得复活:`!session.Executed` 正是让交互重跑抢走在飞 run 的那把钥匙。
            Assert.DoesNotContain(".Executed", executor, StringComparison.Ordinal);
            Assert.DoesNotContain(".Executed", host, StringComparison.Ordinal);
        }

        /// <summary>
        /// 每次执行必须是**新的** executor(task 3.1b/8.2,`specs/target-session`:每 run 独立
        /// RunContext/Executor/报告对象)。SessionHost 一旦把 executor 存成字段,就又变回跨 run 复用。
        /// </summary>
        [Fact]
        public void EachRun_GetsItsOwnExecutor()
        {
            string code = StripComments(File.ReadAllText(
                RepoLayout.Resolve("Rhino/Pipeline/SessionHost.cs")));

            Assert.Contains("new RhinoExecutor(", code, StringComparison.Ordinal);
            Assert.DoesNotContain("RhinoExecutor executor", code, StringComparison.Ordinal);

            int enqueue = code.IndexOf("EnqueueSkillRunAsync", StringComparison.Ordinal);
            int construction = code.IndexOf("new RhinoExecutor(", StringComparison.Ordinal);
            Assert.True(enqueue >= 0 && construction > enqueue,
                "The executor must be constructed per run inside EnqueueSkillRunAsync, not once up front.");
        }

        /// <summary>
        /// 程序集的**发布与释放**必须回到 UI 线程(task 8.2)。加载可以留在 pipe 线程,但就地
        /// 换掉/释放会把一个正在跑 Main 的交互重跑脚下的程序集抽走 —— 命令回调也在 UI 线程读这个槽。
        /// </summary>
        [Fact]
        public void AssemblyPublication_HappensOnTheUiThread()
        {
            string code = StripComments(File.ReadAllText(
                RepoLayout.Resolve("Rhino/Main/RhinoExecutor.cs")));

            // 按括号配对求出每个 UI 编组块的实际区间,再要求每处槽位改动都落在其中之一 ——
            // 只看"同一行"会在 lambda 变成多行块时假红,只看"文件里出现过"又等于没守。
            // (编组入口已从裸 RhinoApp.InvokeAndWait 换成 RhinoUiThread.Dispatcher,见 task 12.3。)
            var uiThreadSpans = new List<(int Start, int End)>();
            const string invoke = "RhinoUiThread.Dispatcher.Invoke(";
            for (int i = code.IndexOf(invoke, StringComparison.Ordinal); i >= 0;
                 i = code.IndexOf(invoke, i + invoke.Length, StringComparison.Ordinal))
            {
                int open = i + invoke.Length - 1;
                int depth = 0;
                for (int j = open; j < code.Length; j++)
                {
                    if (code[j] == '(') depth++;
                    else if (code[j] == ')' && --depth == 0)
                    {
                        uiThreadSpans.Add((open, j));
                        break;
                    }
                }
            }
            Assert.NotEmpty(uiThreadSpans);

            foreach (string mutation in new[] { "host.PublishAssembly(", "host.ClearAssembly(" })
            {
                int found = 0;
                for (int i = code.IndexOf(mutation, StringComparison.Ordinal); i >= 0;
                     i = code.IndexOf(mutation, i + mutation.Length, StringComparison.Ordinal))
                {
                    found++;
                    Assert.True(
                        uiThreadSpans.Any(span => i > span.Start && i < span.End),
                        $"'{mutation}' at offset {i} must run inside a RhinoUiThread.Dispatcher.Invoke block.");
                }
                Assert.True(found > 0, $"Expected '{mutation}' to still be called.");
            }

            // 旧的就地字段换手不得复活。
            Assert.DoesNotContain("currentAssembly", code, StringComparison.Ordinal);
        }

        /// <summary>
        /// Operation 请求必须在**编译与取目标之前**被挡下(task 1.3b/8.3):它没有可编译的代码,
        /// 也不该去抢目标文档。走完半程再失败 = 用一个未实现的能力动了用户文档。
        /// </summary>
        [Fact]
        public void OperationRequests_AreRejectedBeforeCompilingOrAcquiringATarget()
        {
            string code = StripComments(File.ReadAllText(
                RepoLayout.Resolve("Rhino/Main/RhinoExecutor.cs")));

            int kindCheck = code.IndexOf("ExecutionKindPolicy.IsEnabled(", StringComparison.Ordinal);
            int load = code.IndexOf("TryGetCompiledAssemblyInfo(", StringComparison.Ordinal);
            int acquireTarget = code.IndexOf("RhinoDocumentResolver.Capture(", StringComparison.Ordinal);

            Assert.True(kindCheck >= 0, "The executor must gate on the execution kind.");
            Assert.True(load >= 0 && acquireTarget >= 0, "The executor must still compile and acquire a target.");
            Assert.True(kindCheck < load, "The kind gate must precede assembly loading.");
            Assert.True(kindCheck < acquireTarget, "The kind gate must precede target acquisition.");
        }

        /// <summary>
        /// 生产源码文件(排除 obj/bin 生成物)。
        /// 不维护文件清单:清单必然漂移,新文件会被静默漏扫。
        /// </summary>
        static IEnumerable<string> ProductionSources(string projectDirectory)
        {
            string root = RepoLayout.Resolve(projectDirectory);
            string[] excluded = { "obj", "bin" };

            foreach (string path in Directory.EnumerateFiles(root, "*.cs", SearchOption.AllDirectories))
            {
                string relative = path.Substring(root.Length);
                bool skip = false;
                foreach (string segment in excluded)
                {
                    skip |= relative.Contains(
                        $"{Path.DirectorySeparatorChar}{segment}{Path.DirectorySeparatorChar}");
                }
                if (!skip)
                {
                    yield return path;
                }
            }
        }

        static int CountOccurrences(string text, string token)
        {
            int count = 0;
            for (int i = text.IndexOf(token, StringComparison.Ordinal); i >= 0;
                 i = text.IndexOf(token, i + token.Length, StringComparison.Ordinal))
            {
                count++;
            }
            return count;
        }

        // 用 MemberData 而非 InlineData:清单必须是**唯一**来源。两份清单一旦不同步,
        // 新加的文件会被静默漏扫 —— 那就成了「看起来在守、其实没守」的守卫,正是本任务要根除的东西。
        public static IEnumerable<object[]> GuardedExecutionPathFiles()
        {
            foreach (string relativePath in ExecutionPathFiles)
            {
                yield return new object[] { relativePath };
            }
        }

        [Theory]
        [MemberData(nameof(GuardedExecutionPathFiles))]
        public void ExecutionPath_NeverReferencesActiveDoc(string relativePath)
        {
            string code = StripComments(File.ReadAllText(RepoLayout.Resolve(relativePath)));

            Assert.DoesNotContain("RhinoDoc.ActiveDoc", code, StringComparison.Ordinal);
            Assert.DoesNotContain("ActiveDoc", code, StringComparison.Ordinal);
        }

        [Fact]
        public void GuardCoversEveryExecutionPathFileThatExists()
        {
            // 防止清单里写了个已改名/已删除的路径,让守卫悄悄空转。
            foreach (string relativePath in ExecutionPathFiles)
            {
                Assert.True(
                    File.Exists(RepoLayout.Resolve(relativePath)),
                    $"Guarded execution-path file is missing: {relativePath}");
            }
        }

        /// <summary>剥掉行注释与块注释:守卫必须看真实代码,不能靠改措辞绕过。</summary>
        static string StripComments(string source)
        {
            string withoutBlocks = Regex.Replace(source, @"/\*.*?\*/", "", RegexOptions.Singleline);
            return Regex.Replace(withoutBlocks, @"//[^\n]*", "");
        }

        static string ToPlatformPath(string relativePath)
        {
            return relativePath.Replace('/', Path.DirectorySeparatorChar);
        }

        static readonly string RepoRoot = RepoLayout.Root;

    }
}
