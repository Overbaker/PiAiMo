// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Linq;
using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.Concurrency.Tests
{
    /// <summary>
    /// 「插件绝不该有能力杀掉宿主进程」的守卫。后台线程上的未处理异常会直接终结 Rhino ——
    /// 这不是理论风险:net48 编译的带 `PipeSecurity` 的 `NamedPipeServerStream` 构造函数在 Rhino 8 的
    /// .NET 8 运行时不存在,插件一启动就把整个 Rhino 带走了(2026-07-26 真机实证)。
    ///
    /// 关键在于**兜底必须在调用点外层**:缺失 API 的 `MissingMethodException` 是在 JIT 目标方法那一刻抛的,
    /// 此时还没进入方法体,方法**内部**的 catch 结构上就接不住。所以这里断言每个线程入口都是一个
    /// 只做 try/catch 的薄包装,而不是直接把干活的方法交给 `new Thread(...)`。
    /// </summary>
    public class ThreadRootGuardTests
    {
        static readonly string[] ThreadOwningFiles =
        {
            "Core/Pipeline/ControlPipeServerBase.cs",
            "Core/Pipeline/SessionPipeServerBase.cs",
            "Rhino/Pipeline/ControlPipeServer.cs",
            "Rhino/Pipeline/PipeServer.cs",
            "Rhino/ScriptInstance/LinkSelect/Linker.cs",
            "Grasshopper/Pipeline/ControlPipeServer.cs",
            "Grasshopper/Pipeline/PipeServer.cs",
        };

        public static IEnumerable<object[]> Files()
        {
            foreach (string f in ThreadOwningFiles) yield return new object[] { f };
        }

        [Theory]
        [MemberData(nameof(Files))]
        public void EveryThreadEntryPoint_IsWrappedInACatchAll(string relativePath)
        {
            string code = StripComments(File.ReadAllText(RepoLayout.Resolve(relativePath)));

            foreach (Match m in Regex.Matches(code, // 两种写法都要认：`new Thread(Method)` 与 `new Thread(() => Method(args))`。
            // 先前只认前者，于是 Linker 的 lambda 形式**从未被检查过** —— 而它恰好是对的，
            // 所以这个洞一直没有症状。守卫的价值取决于它扫得到什么，不取决于它跑没跑。
            @"new\s+Thread\(\s*(?:\(\s*\)\s*=>\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*[()]"))
            {
                string entry = m.Groups[1].Value;
                // 线程入口方法体必须是「try { 干活(); } catch」这个形状 —— 兜底在调用点外层才拦得住 JIT 期异常。
                Match body = Regex.Match(
                    code,
                    @"void\s+" + Regex.Escape(entry) + @"\s*\([^)]*\)\s*\{\s*try\s*\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\([^)]*\)\s*;\s*\}\s*catch\s*\(\s*Exception",
                    RegexOptions.Singleline);

                Assert.True(body.Success,
                    $"Thread entry '{entry}' in {relativePath} must be a thin try/catch wrapper around the real work, "
                    + "otherwise a JIT-time failure inside it takes the whole Rhino process down.");
            }
        }

        /// <summary>
        /// **没有线程入口逃出守卫清单。**
        ///
        /// 上面那条守卫是 `foreach (Match ...)`：被守文件里一个 `new Thread` 都没有时，
        /// 它一行都不检查却照样绿。控制管道的线程创建刚从两个宿主搬进共享核 ——
        /// 若只靠人记得同步清单，守卫会在某次搬家后静默变成空转，而"空转"与"守住了"在结果上无法区分。
        ///
        /// 所以反过来查：扫全部产品工程，任何 `new Thread(` 所在的文件都必须在清单里。
        /// </summary>
        [Fact]
        public void NoThreadCreationEscapesTheGuardedSet()
        {
            // **只扫进插件进程的工程**。立意是「插件绝不该有能力杀掉 Rhino」——
            // 编辑器与 Router 是独立进程，它们的线程死了不会带走宿主，不适用这条纪律。
            RepoProject[] inPluginProcess =
            {
                RepoProject.Core, RepoProject.Rhino, RepoProject.Grasshopper,
            };
            var guarded = new HashSet<string>(
                ThreadOwningFiles.Select(x => Path.GetFullPath(RepoLayout.Resolve(x))),
                StringComparer.OrdinalIgnoreCase);

            var escaped = new List<string>();
            int found = 0;
            foreach (RepoProject project in inPluginProcess)
            {
                foreach (string path in RepoLayout.ProductionSources(project))
                {
                    string code = StripComments(File.ReadAllText(path));
                    int hits = Regex.Matches(code, @"new\s+Thread\(").Count;
                    if (hits == 0) continue;

                    found += hits;
                    if (!guarded.Contains(Path.GetFullPath(path)))
                    {
                        escaped.Add(Path.GetRelativePath(RepoLayout.Root, path));
                    }
                }
            }

            Assert.True(escaped.Count == 0,
                "这些文件创建了线程但不在 ThreadOwningFiles 清单里，线程根兜底没人盯着："
                + string.Join(", ", escaped));
            Assert.True(found > 0, "全仓一个 new Thread 都没扫到 —— 守卫已经空转，先修扫描面再说。");
        }

        static string StripComments(string source)
        {
            string withoutBlocks = Regex.Replace(source, @"/\*.*?\*/", "", RegexOptions.Singleline);
            return Regex.Replace(withoutBlocks, @"//[^\n]*", "");
        }

        static string ToPlatformPath(string p) => p.Replace('/', Path.DirectorySeparatorChar);

        static readonly string RepoRoot = RepoLayout.Root;

    }
}
