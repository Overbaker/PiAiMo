// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using Xunit;
using AiMo.TestSupport;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 宿主适配器**不得**用 <c>foreach doc.Objects</c> 枚举文档对象。
    ///
    /// `RhinoDoc.ObjectTable` 的 <c>GetEnumerator()</c> 与它显式实现的 <c>ICollection.CopyTo</c>
    /// **给出的不是同一个集合**：前者跳过隐藏对象与关闭图层上的对象。
    /// 2026-08-10 真机实测：同一份 15540 对象的文档，`CopyTo` 给 15540，**`foreach` 只给 1367**。
    ///
    /// 这条差异已经咬过两次：
    ///   1. `get_objects` 传了 Layer 过滤就从 LINQ 的 ICollection 快路径退回 GetEnumerator()，
    ///      同一个算子因为一个不相干的参数少看了 11 倍的文档，且不报截断；
    ///   2. `SnapshotObjectIds` 用 foreach 枚举 → 新建对象若不在那 1367 里，
    ///      前后快照都不含它 → EffectSet 判空 → 世代不推进 → **乐观并发保护静默失效**。
    ///
    /// 两次都是「看起来对、跑起来少一个量级、而且不报错」。所以钉死在这里：
    /// 要枚举全量，走 <c>RhinoOperationSupport.AllObjects</c>（`ICollection.CopyTo`）。
    /// </summary>
    public class DocumentEnumerationGuardTests
    {
        static string RepoRoot => RepoLayout.Root;

        /// <summary>
        /// 扫描宿主插件源码里的 <c>foreach (... in ....Objects)</c>。
        /// 只认 `Document.Objects` / `doc.Objects` 这类**文档对象表**的枚举，
        /// 不误伤别的名为 Objects 的成员。
        /// </summary>
        [Fact]
        public void HostAdapters_DoNotEnumerateObjectTableWithForeach()
        {
            var pattern = new Regex(
                @"foreach\s*\([^)]*\sin\s+[A-Za-z_][A-Za-z0-9_\.]*(?:Document|doc)\.Objects\s*\)",
                RegexOptions.IgnoreCase);

            AssertNoOffenders(pattern, "foreach over the Rhino object table");
        }

        /// <summary>
        /// 🔴 <c>foreach</c> 只是这个坑的**一种写法**。
        ///
        /// 2026-08-10：只拦 <c>foreach</c> 的那一版守卫漏掉了 <c>CaptureGrounding</c> 里的
        /// <c>context.Document.Objects.Select(...)</c> —— LINQ 走的是同一个 <c>GetEnumerator()</c>，
        /// 因为 <c>ObjectTable</c> 只实现**非泛型** <c>ICollection</c>，没有 <c>IList&lt;T&gt;</c> 快路径。
        /// 于是 <c>GroundingMode.Full</c> 的画布摘要同样只看得到那 1367 个。
        ///
        /// 反直觉的分界正是洞的形状：
        ///   <c>ToList</c>/<c>ToArray</c>/<c>Count</c> 走 <c>ICollection</c> 快路径 → **看得到全部**；
        ///   <c>Select</c>/<c>Where</c>/<c>Any</c>/<c>First</c>/<c>OrderBy</c> 逐个拉枚举器 → **只看到 1367**。
        ///
        /// 教训：写守卫要照着「这个 API 有几种被枚举的语法」列，而不是照着「上次踩的那个写法」列。
        /// </summary>
        /// <remarks>
        /// ⚠️ **正则守不住这个洞,这里只是把已知入口堵上。**
        /// 双模型审查(2026-08-10)各自点出了等价绕过路径:<c>Cast&lt;T&gt;</c>/<c>OfType&lt;T&gt;</c>、
        /// <c>?.</c>、`Document` 与 `.Objects` 之间换行、
        /// <c>var objs = doc.Objects; objs.Select(...)</c> 这种别名、以及静态 <c>Enumerable.*</c>。
        /// 下面把前四种都覆盖了(别名单独一条测试),但**新的 LINQ 算子出现时这份名单不会自己长**。
        /// durable 的做法是 Roslyn 分析器按语义封杀 <c>ObjectTable.GetEnumerator()</c> ——
        /// 已登记为后续项,不在本次范围内。
        /// </remarks>
        [Fact]
        public void HostAdapters_DoNotEnumerateObjectTableWithLazyLinq()
        {
            string[] lazyOperators =
            {
                "Select", "SelectMany", "Where", "Any", "All", "First", "FirstOrDefault", "Last", "LastOrDefault",
                "Single", "SingleOrDefault", "OrderBy", "OrderByDescending", "ThenBy", "GroupBy", "Skip", "SkipWhile",
                "Take", "TakeWhile", "Concat", "Zip", "Distinct", "DistinctBy", "Reverse", "Sum", "Min", "Max",
                "MinBy", "MaxBy", "Average", "Aggregate", "AggregateBy", "GetEnumerator",
                // 审查点名的两个漏洞:它们把非泛型表转成 IEnumerable<T>,之后一路都是惰性的。
                "Cast", "OfType",
                // 带谓词的 Count/LongCount 是 LINQ 调用(走枚举器);无参的 .Count 是 ICollection 属性,安全。
                // 靠下面的 `[(<]` 收尾来区分:属性访问后面不会紧跟 `(`。
                "Count", "LongCount", "CountBy",
            };

            // `?.` 与 `Document`/`.Objects` 之间的换行都要吃掉 —— 两者都是审查点名的绕过路径。
            var pattern = new Regex(
                @"(?:Document|doc)\s*(?:\r?\n\s*)?\??\.\s*Objects\s*(?:\r?\n\s*)?\??\.\s*(?:"
                    + string.Join("|", lazyOperators) + @")\s*[(<]",
                RegexOptions.IgnoreCase);

            AssertNoOffenders(pattern, "lazy LINQ over the Rhino object table");
        }

        /// <summary>
        /// 别名绕过:<c>var objs = doc.Objects;</c> 之后对 <c>objs</c> 做任何 LINQ,
        /// 上面那条基于「紧跟在 .Objects 后面」的正则一个都抓不到。
        /// 所以干脆禁止把对象表整体赋给局部变量 —— 要全量就走 <c>AllObjects()</c>,它返回的是快照。
        /// </summary>
        [Fact]
        public void HostAdapters_DoNotAliasTheObjectTableIntoALocal()
        {
            var pattern = new Regex(
                @"(?:var|ObjectTable|IEnumerable<[^>]+>|ICollection<[^>]+>)\s+[A-Za-z_][A-Za-z0-9_]*\s*=\s*"
                    + @"[A-Za-z_][A-Za-z0-9_\.]*(?:Document|doc)\s*\??\.\s*Objects\s*;",
                RegexOptions.IgnoreCase);

            AssertNoOffenders(pattern, "aliasing the Rhino object table into a local");
        }

        /// <remarks>
        /// **只扫 <c>AiMo.Rhino</c>,而且这不是偷懒。**
        ///
        /// 审查建议把范围扩到所有可能接触 ObjectTable 的工程,实测扩到 <c>AiMo.Grasshopper</c> 后
        /// 打出 9 个**全是误报**的命中:GH 侧的 <c>GH_Document.Objects</c> 与
        /// <c>RhinoDoc.ObjectTable</c> 同名但是两个毫不相干的类型 ——
        /// 前者就是个普通集合(元素是 <c>IGH_DocumentObject</c>),没有隐藏对象/关闭图层那套过滤语义,
        /// 对它做 LINQ 完全正当。
        ///
        /// 也就是说:**这条守卫的判别依据是类型,而文本扫描看不到类型。**
        /// 所以它的适用范围天然被限制在「已知 <c>Document</c> 就是 <c>RhinoDoc</c>」的工程里。
        /// 这正是需要 Roslyn 分析器的第二个理由(第一个是算子名单会腐烂)。
        /// </remarks>
        static void AssertNoOffenders(Regex pattern, string what)
        {
            var offenders = new List<string>();
            foreach (string path in RepoLayout.ProductionSources(RepoProject.Rhino))
            {
                string source = StripComments(File.ReadAllText(path));
                foreach (Match match in pattern.Matches(source))
                {
                    offenders.Add($"{Path.GetRelativePath(RepoRoot, path)}: {Collapse(match.Value)}");
                }
            }

            Assert.True(offenders.Count == 0,
                what + " skips hidden objects and objects on closed layers (15540 vs 1367 measured). "
                + "Use RhinoOperationSupport.AllObjects() instead. Offenders:\n  "
                + string.Join("\n  ", offenders));
        }

        static string Collapse(string value) => Regex.Replace(value, @"\s+", " ").Trim();

        static IEnumerable<string> SourceFilesOf(string project)
        {
            string root = Path.Combine(RepoRoot, project);
            if (!Directory.Exists(root)) return Array.Empty<string>();

            return Directory.EnumerateFiles(root, "*.cs", SearchOption.AllDirectories)
                .Where(path => !path.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}")
                    && !path.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}"));
        }

        /// <summary>注释里出现这个写法是**在讲它为什么不能用**,不该被判违规。</summary>
        static string StripComments(string source)
        {
            source = Regex.Replace(source, @"/\*.*?\*/", "", RegexOptions.Singleline);
            return Regex.Replace(source, @"//[^\r\n]*", "");
        }
    }
}
