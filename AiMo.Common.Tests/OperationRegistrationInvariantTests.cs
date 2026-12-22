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
    /// 逐操作的语义保证(task 8.10 / 9.9)。
    ///
    /// **8.10 的主体不在这里**:EffectSet、undo、grounding、世代都由咽喉点按 <c>Mutability</c>
    /// 统一施加,见 <c>OperationCatalogTests.TheFixedOrder_*</c> / <c>ReadOnlyOperation_*</c>。
    /// 那几条比逐操作跑一遍更强 —— 它们证明的是**构造上如此**,新增一条操作自动继承,
    /// 而逐操作测试只能覆盖写测试那天存在的那些。
    ///
    /// 这里只补咽喉点看不见的一件事:**注册时的标注是否可信**。
    ///
    /// ⚠️ 曾试过用源码扫描判断「handler 实际是否改了宿主」,已放弃:
    /// 多数 handler 经 helper 落盘(<c>context.AddAll</c> / <c>Emit</c> / 组内私有方法),
    /// 文本里看不到调用面,38 条 mutating 里只认得出 12 条。一个只覆盖三分之一、名字却像覆盖全部的
    /// 守卫比没有更糟 —— 它把"没扫到"读成"没问题"。要真做,得在测试里写调用图分析,那是错的工具。
    /// </summary>
    public class OperationRegistrationInvariantTests
    {
        static readonly string RepoRoot = RepoLayout.Root;

        sealed record Registration(string Name, string Mutability, string File);

        /// <summary>
        /// <c>select_by_query</c> 的谓词面必须与 <c>query_objects</c> 逐条对齐。
        ///
        /// 两个 DTO 是分开声明的 —— 不能复用同一个类型,因为查询那个带着 <c>Page</c> 与两个
        /// <c>Include*</c>,而分页对选择是有害的(会变成「只选中前 500 个」还报成功)。
        /// 代价是它们会漂移:给查询加一条谓词而忘了给选择加,两个算子从此对同一组条件给出不同答案,
        /// **而且没有任何东西会报错** —— 调用方只会觉得「选中的数量有时候不对」。
        ///
        /// 这条守卫按属性逐条对账,少一条就判红。它也顺带钉住反方向:
        /// 选择那边**不得**长出 <c>Page</c>。
        /// </summary>
        [Fact]
        public void SelectByQuery_MirrorsEveryQueryPredicate()
        {
            IReadOnlyDictionary<string, string> query = Properties(
                "Rhino/Operations/ObjectQueryOperations.cs", "QueryObjectsParameters");
            IReadOnlyDictionary<string, string> select = Properties(
                "Rhino/Operations/AnalysisSelectionLayerOperations.cs", "SelectByQueryParameters");

            // 只影响返回体或分页的字段不属于谓词面,选择那边本就不该有。
            var notPredicates = new[] { "Page", "IncludeUserStrings", "IncludeGeometrySummary" };

            var missing = new List<string>();
            foreach ((string name, string type) in query)
            {
                if (notPredicates.Contains(name)) continue;
                if (!select.TryGetValue(name, out string mirrored))
                {
                    missing.Add($"select_by_query is missing predicate '{name}' ({type}).");
                }
                else if (LastSegment(mirrored) != LastSegment(type))
                {
                    missing.Add($"predicate '{name}' is {type} on query_objects but {mirrored} on select_by_query.");
                }
            }
            Assert.True(missing.Count == 0, string.Join("\n", missing));

            foreach (string leaked in notPredicates.Where(select.ContainsKey))
            {
                Assert.Fail($"select_by_query must not carry '{leaked}'. "
                    + "Paginating a selection silently selects only the first page and still reports success.");
            }
        }

        /// <summary><c>Foo.Bar</c> 与 <c>Bar</c> 是同一个类型 —— 两个 DTO 在不同命名空间里限定方式不同。</summary>
        static string LastSegment(string type) => type.Split('.').Last();

        /// <summary>从源码里取一个类声明的公开属性(名字 → 声明类型)。按花括号配对切出类体,不做全文正则。</summary>
        static IReadOnlyDictionary<string, string> Properties(string relativePath, string className)
        {
            string text = File.ReadAllText(
                RepoLayout.Resolve(relativePath));

            int declaration = text.IndexOf("class " + className, StringComparison.Ordinal);
            Assert.True(declaration >= 0, $"{className} is not declared in {relativePath}.");

            int open = text.IndexOf('{', declaration);
            int depth = 0;
            int close = open;
            for (int i = open; i < text.Length; i++)
            {
                if (text[i] == '{') depth++;
                else if (text[i] == '}' && --depth == 0) { close = i; break; }
            }

            var pattern = new Regex(@"public\s+(?<type>[\w\.\?\[\]<>,\s]+?)\s+(?<name>\w+)\s*\{\s*get;\s*set;\s*\}");
            return pattern.Matches(text.Substring(open, close - open))
                .ToDictionary(m => m.Groups["name"].Value, m => m.Groups["type"].Value.Trim(), StringComparer.Ordinal);
        }


        /// <summary>
        /// 每条注册都声明了一个已知的 <c>Mutability</c>,且两类都真的存在。
        ///
        /// 计数锚在注册总数:少一条说明某个注册的参数写歪了(位置参数错位是能编过的),
        /// 全是同一类说明这个标注根本没在区分 —— 那时 undo 与 EffectSet 要么全不施加、要么全施加。
        /// </summary>
        [Fact]
        public void EveryRegistrationDeclaresAKnownMutability()
        {
            IReadOnlyList<Registration> all = Registrations();

            // 63 条上游对等面 + AiMo 自有若干(文档生命周期 Rhino 4 + GH 4、gh_get_wire_graph、
            // query_objects、get_objects_info、get_oriented_bounding_box、select_by_query、load_grasshopper)。
            // 逐条理由见 RhinoMcpParityTests.AimoOwnOperations —— 那张表与这个数必须一起改。
            // 79 自 `a5f389d`(recover GH creation and preview workflows) 起：那次加了
            // `gh_prepare_preview` 并已登记进 RhinoMcpParityTests 的对等表，但漏改了这个数，
            // 于是本测试自那次提交起一直红。**与世代外露无关**：那个 change 不注册任何算子。
            // 80 自 aimo-harness-task-alignment 3.1 起：新增只读组合调查 `investigate_scene`，
            // 同时已改 RhinoMcpParityTests 的对等表与那边的两个计数——三处必须一起动。
            // 82 自 aimo-harness-task-alignment 6.2 起：新增只读显示状态观测 `get_display_state`
            // 与受控视图准备 `prepare_viewport`；对等表与那边的两个计数同样一起改了。
            // Includes the two design-workflow operations already committed at 4a6e981 and the detail verifier.
            // 86 with design-workflow 3.5 `gh_open_exact_definition` (parity table and its two counts changed together).
            // 88 with design-workflow 8.4 `export_snapshot` and `gh_open_document_path` (parity table and counts changed together).
            // 91 with host-integration 1.1 (three ReadOnly gh_anchor_* operations; parity table and its two counts changed together).
            // 89 with host-integration 9.3 (gh_batch_search_components / gh_batch_get_component_type_info retired in favour of Sequence).
            // 87 with host-integration 9.4 (save_document_as / gh_save_document_as merged into save_document / gh_save_document@1.1.0
            // with an optional Path). The parity judgement is now against the official baseline (RhinoMcpParityTests,
            // openspec/baselines/aimo-official-alignment.json + aimo-extra-operations.json); its counts move with this one.
            // 88: gh_set_parameter_references (host-followups 1.5).
            // Additional read-only design area measurement added by this release.
            Assert.Equal(90, all.Count);
            Assert.All(all, r => Assert.Contains(r.Mutability, new[] { "ReadOnly", "Mutating" }));
            Assert.Contains(all, r => r.Mutability == "Mutating");
            Assert.Contains(all, r => r.Mutability == "ReadOnly");
        }

        /// <summary>
        /// 已知应当改动宿主的操作必须标成 Mutating。清单是**手挑的**且只增不减 ——
        /// 它不假装覆盖全部,只钉住那些「标错了就会静默绕过 undo 和 EffectSet」的典型条目。
        /// </summary>
        [Theory]
        [InlineData("gh_open_document")]
        [InlineData("gh_open_document_path")]
        [InlineData("gh_associate_rhino_document")]
        [InlineData("gh_save_document")]
        [InlineData("gh_close_document")]
        [InlineData("open_document")]
        [InlineData("new_document")]
        [InlineData("save_document")]
        [InlineData("create_object")]
        [InlineData("create_objects")]
        [InlineData("modify_object")]
        [InlineData("delete_object")]
        [InlineData("update_object_attributes")]
        [InlineData("set_object_user_strings")]
        [InlineData("create_layer")]
        [InlineData("delete_layer")]
        [InlineData("boolean_union")]
        [InlineData("loft")]
        [InlineData("undo")]
        [InlineData("redo")]
        [InlineData("run_command")]
        [InlineData("execute_rhinoscript_python_code")]
        [InlineData("gh_add_component")]
        [InlineData("gh_delete_component")]
        [InlineData("gh_connect_components")]
        [InlineData("gh_clear_canvas")]
        [InlineData("gh_build_graph")]
        [InlineData("gh_set_parameter_value")]
        [InlineData("gh_set_parameter_references")]
        // 受控视图准备。它一个对象都不建不删,标 Mutating 是因为 Cloud 侧按 mutability 判断
        // 「这次调用是否让既有截图失效」(visual-policy.ts 的 changesVisualResult):标成只读就等于
        // 宣称「看图这件事不受影响」,而改完显示模式或相机之后,先前那张图描述的已不是当前视图。
        [InlineData("prepare_viewport")]
        public void KnownMutatingOperations_AreRegisteredAsMutating(string name)
        {
            Registration registration = Registrations().Single(r => r.Name == name);
            Assert.Equal("Mutating", registration.Mutability);
        }

        /// <summary>纯查询必须是 ReadOnly:标成 Mutating 会白白要一个世代、还开一层没用的 undo。</summary>
        [Theory]
        [InlineData("get_document_summary")]
        [InlineData("get_objects")]
        [InlineData("get_object_info")]
        [InlineData("analyze_objects")]
        [InlineData("describe_capabilities")]
        [InlineData("capture_viewport")]
        [InlineData("gh_get_canvas_state")]
        [InlineData("gh_search_components")]
        [InlineData("gh_get_parameter_value")]
        [InlineData("select_by_query")]
        [InlineData("get_display_state")]
        // A copy to a managed output; the open document's path and saved state stay unchanged.
        [InlineData("export_snapshot")]
        public void KnownReadOnlyOperations_AreRegisteredAsReadOnly(string name)
        {
            Registration registration = Registrations().Single(r => r.Name == name);
            Assert.Equal("ReadOnly", registration.Mutability);
        }

        /// <summary>
        /// 画布变更必须落在解算里(task 9.9)。GH 的对象增删要经一次解算才对下游生效;
        /// 少了它,报告说"改完了"而下游参数还停在旧值上,调用方据此推理下一步就会全错。
        ///
        /// 按**文件**判定而不是按 handler:handler 常把变更交给组内 helper,
        /// 而 helper 与它的解算调用总在同一个文件里。粒度粗,但结论是真的。
        /// </summary>
        [Fact]
        public void EveryGrasshopperGroupThatMutatesTheCanvas_AlsoRunsASolution()
        {
            string[] canvasWrites = { "AddObject(", "RemoveObjects(", "AddSource(", "RemoveSource(" };

            string[] offenders = GroupFiles("Grasshopper/Operations")
                .Where(file => canvasWrites.Any(w => file.Code.Contains(w, StringComparison.Ordinal)))
                .Where(file => !file.Code.Contains("NewSolution(", StringComparison.Ordinal))
                .Select(file => file.Name)
                .ToArray();

            Assert.True(offenders.Length == 0,
                "Mutates the canvas but never runs a solution; downstream stays stale: " + string.Join(", ", offenders));
        }

        /// <summary>反空转:上面那条若一个文件都没扫到,它就恒绿。</summary>
        [Fact]
        public void TheCanvasMutationScan_ActuallySeesSomething()
        {
            int mutatingGroups = GroupFiles("Grasshopper/Operations")
                .Count(file => file.Code.Contains("AddObject(", StringComparison.Ordinal)
                    || file.Code.Contains("RemoveObjects(", StringComparison.Ordinal));

            Assert.True(mutatingGroups >= 2,
                $"Only {mutatingGroups} Grasshopper group file(s) appear to touch the canvas; the scan is vacuous.");
        }

        // —— 来源 ——

        static IEnumerable<(string Name, string Code)> GroupFiles(string directory)
        {
            string root = RepoLayout.Resolve(directory);
            foreach (string path in Directory.EnumerateFiles(root, "*.cs").OrderBy(x => x, StringComparer.Ordinal))
            {
                string code = File.ReadAllText(path);
                if (code.Contains(": OperationGroup<", StringComparison.Ordinal))
                {
                    yield return (Path.GetFileName(path), code);
                }
            }
        }

        static IReadOnlyList<Registration> Registrations()
        {
            var pattern = new Regex(
                @"Add<[^>]+>\(\s*""(?<name>[a-z0-9_]+)""\s*,\s*""[^""]+""\s*,\s*OperationMutability\.(?<mutability>\w+)");

            var result = new List<Registration>();
            foreach (string directory in new[] { "Rhino/Operations", "Grasshopper/Operations" })
            {
                foreach ((string name, string code) in GroupFiles(directory))
                {
                    foreach (Match match in pattern.Matches(code))
                    {
                        result.Add(new Registration(
                            match.Groups["name"].Value, match.Groups["mutability"].Value, name));
                    }
                }
            }
            return result;
        }
    }
}
