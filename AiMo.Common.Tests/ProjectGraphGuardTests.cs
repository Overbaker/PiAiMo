// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Xml.Linq;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 工程依赖图守卫（P1/P2）。
    ///
    /// 契约层正在被拆成多个程序集，而**按目录机械拆分会成环** —— `Session↔Targeting`、
    /// `Router↔Transport` 今天就是双向的，只是它们同处一个程序集所以看不见。
    ///
    /// **覆盖范围（实测确认，不要高估）**：环若落在本测试工程**自己的依赖闭包内**，
    /// MSBuild 会先报 `MSB4006` 而本测试根本跑不起来 —— 那种情况由编译器兜住。
    /// 本守卫真正覆盖的是**闭包之外**的环（实测：`AiMo.Router.Core ↔ AiMo.Router.Dispatch`
    /// 注入后本测试变红，而构建正常）。它的产出是**环的完整路径**，
    /// 而 MSB4006 只说"有环"、不说环在哪。
    /// </summary>
    public class ProjectGraphGuardTests
    {
        [Fact]
        public void ProjectReferenceGraphIsAcyclic()
        {
            IReadOnlyDictionary<string, string[]> graph = BuildGraph();
            var state = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
            var stack = new List<string>();
            var cycles = new List<string>();

            foreach (string node in graph.Keys)
            {
                Visit(node, graph, state, stack, cycles);
            }

            Assert.True(cycles.Count == 0, "工程引用成环：" + string.Join(" | ", cycles));
        }

        /// <summary>
        /// 纯逻辑层不得引入宿主依赖。
        ///
        /// `AiMo.Host.Runtime` 的**全部存在理由**就是这一条：它装的是会话绑定 LRU、取消注册表、
        /// 运行状态跟踪 —— 并发与状态机，最需要被单独验证的那批东西。一旦它引了
        /// RhinoCommon/Grasshopper/WPF，这些测试就只能在 Windows 上跑，而那正是当初把
        /// `SessionBindingStore` 从注入 seam 改成进程内实现时**有意消除**的成本。
        ///
        /// 破坏它是静默的：加个包引用之后，Linux 上只是「这个工程编不了」，
        /// 看起来像环境问题而不是设计退化。
        /// </summary>
        [Fact]
        public void PureLayersDeclareNoHostPackages()
        {
            RepoProject[] pure =
            {
                RepoProject.Contracts, RepoProject.Canvas,
                RepoProject.Operations, RepoProject.HostRuntime,
            };
            string[] hostPackages = { "RhinoCommon", "Grasshopper", "RoslynPad", "System.Windows" };

            foreach (RepoProject project in pure)
            {
                string file = RepoLayout.ProjectFile(project);
                if (!File.Exists(file)) continue;

                XDocument document = XDocument.Load(file);

                string[] packages = document.Descendants("PackageReference")
                    .Select(x => (string?)x.Attribute("Include") ?? "")
                    .ToArray();
                foreach (string package in packages)
                {
                    foreach (string host in hostPackages)
                    {
                        Assert.False(package.IndexOf(host, StringComparison.OrdinalIgnoreCase) >= 0,
                            $"{RepoLayout.ProjectName(project)} 引入了宿主包 {package}；纯逻辑层的可测性就此失去。");
                    }
                }

                Assert.DoesNotContain(document.Descendants("UseWPF").Select(x => x.Value),
                    value => string.Equals(value, "true", StringComparison.OrdinalIgnoreCase));
                Assert.DoesNotContain(document.Descendants("UseWindowsForms").Select(x => x.Value),
                    value => string.Equals(value, "true", StringComparison.OrdinalIgnoreCase));

                foreach (string tfm in document.Descendants("TargetFramework")
                             .Concat(document.Descendants("TargetFrameworks"))
                             .Select(x => x.Value))
                {
                    Assert.False(tfm.Contains("-windows", StringComparison.OrdinalIgnoreCase),
                        $"{RepoLayout.ProjectName(project)} 的目标框架 {tfm} 绑到了 Windows；纯逻辑层不该如此。");
                }
            }
        }

        /// <summary>拆出来的新工程不得反向依赖宿主或 Router —— 那会把「共享层」变成「上层」。</summary>
        [Fact]
        public void SharedLayerDoesNotDependOnHostsOrRouter()
        {
            RepoProject[] shared =
            {
                RepoProject.Contracts, RepoProject.Canvas,
                RepoProject.Operations, RepoProject.HostRuntime,
            };
            string[] forbidden =
            {
                RepoLayout.ProjectName(RepoProject.Rhino),
                RepoLayout.ProjectName(RepoProject.Grasshopper),
                RepoLayout.ProjectName(RepoProject.Router),
                RepoLayout.ProjectName(RepoProject.RouterCore),
                RepoLayout.ProjectName(RepoProject.Editor),
            };

            foreach (RepoProject project in shared)
            {
                string file = RepoLayout.ProjectFile(project);
                if (!File.Exists(file)) continue;

                foreach (string reference in References(file))
                {
                    foreach (string bad in forbidden)
                    {
                        Assert.False(reference.IndexOf(bad, StringComparison.OrdinalIgnoreCase) >= 0,
                            $"{RepoLayout.ProjectName(project)} 引用了 {bad}；共享层不得反向依赖上层。");
                    }
                }
            }
        }

        static void Visit(
            string node,
            IReadOnlyDictionary<string, string[]> graph,
            Dictionary<string, int> state,
            List<string> stack,
            List<string> cycles)
        {
            if (state.TryGetValue(node, out int mark))
            {
                if (mark == 1) cycles.Add(string.Join(" → ", stack.SkipWhile(x => x != node)) + " → " + node);
                return;
            }

            state[node] = 1;
            stack.Add(node);
            foreach (string next in graph.TryGetValue(node, out string[]? edges) ? edges : Array.Empty<string>())
            {
                Visit(next, graph, state, stack, cycles);
            }
            stack.RemoveAt(stack.Count - 1);
            state[node] = 2;
        }

        static IReadOnlyDictionary<string, string[]> BuildGraph()
        {
            var graph = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase);

            foreach (string file in Directory.EnumerateFiles(RepoLayout.Root, "*.csproj", SearchOption.AllDirectories))
            {
                if (IsBuildOutput(file)) continue;

                string owner = Path.GetFileNameWithoutExtension(file);
                string directory = Path.GetDirectoryName(file)!;

                graph[owner] = References(file)
                    .Select(reference => Path.GetFullPath(Path.Combine(
                        directory, reference.Replace('\\', Path.DirectorySeparatorChar))))
                    .Select(Path.GetFileNameWithoutExtension)
                    .Select(name => name!)
                    .ToArray();
            }
            return graph;
        }

        static string[] References(string projectFile) =>
            XDocument.Load(projectFile)
                .Descendants("ProjectReference")
                .Select(x => (string?)x.Attribute("Include") ?? "")
                .Where(x => x.Length > 0)
                .ToArray();

        static bool IsBuildOutput(string path)
        {
            char separator = Path.DirectorySeparatorChar;
            return path.Contains($"{separator}obj{separator}") || path.Contains($"{separator}bin{separator}");
        }
    }
}
