// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text.RegularExpressions;
using AiMo.TestSupport;

namespace AiMo.Router.Tests;

/// <summary>
/// SKILL.md 的手写表格守卫(task 8.4)。
///
/// 挡的不是"表格"这种形式,而是**把一份会漂移的契约抄进散文**这件事:
/// 错误码、报告字段、退出码都随代码变,而抄本不会 —— 它会一直读起来像权威,
/// 直到有人照着它去处理一个早已不存在的码。真源是 `describe_capabilities` 与 wire spec,
/// 两者都由守卫与实现对账。
///
/// 判断规则(operation 优先于 C#、fail-fast、目标歧义处置顺序)**必须留下** ——
/// 那些是判断,不是契约抄本,没有会漂移的对应物。
/// </summary>
public class SkillDocsGuardTests
{
    static readonly string RepoRoot = RepoLayout.Root;

    /// <summary>
    /// 运行期产出的东西 —— 码与退出码 —— 在任何 SKILL.md 里都不得列表。它们随代码变,抄本不会。
    /// </summary>
    static readonly string[] ForbiddenEverywhere = { "code", "error code", "exit code" };

    /// <summary>
    /// <c>| Field |</c> 只在**共享契约文档**里禁止:那里的字段表复述的是 `ExecutionReport`,
    /// 而它由 `AiMo.Common` 定义、会随版本变。
    ///
    /// 子技能里的字段表是**用户自己要写的输入格式**(composer 的 JSON spec)——
    /// 它没有第二个真源可漂移,而且删掉它用户就无从知道该写什么。两者不是一回事,不能一刀切。
    /// </summary>
    const string SharedContractDoc = "skills/aimo/SKILL.md";

    static string[] SkillDocs() => Directory
        .EnumerateFiles(Path.Combine(RepoRoot, "skills"), "SKILL.md", SearchOption.AllDirectories)
        .OrderBy(path => path, StringComparer.Ordinal)
        .ToArray();

    [Fact]
    public void SkillDocs_NoHandwrittenTables()
    {
        var offenders = new List<string>();

        foreach (string path in SkillDocs())
        {
            string relative = Path.GetRelativePath(RepoRoot, path).Replace('\\', '/');
            string[] forbidden = relative == SharedContractDoc
                ? ForbiddenEverywhere.Append("field").ToArray()
                : ForbiddenEverywhere;

            string[] lines = File.ReadAllLines(path);
            for (int i = 0; i < lines.Length - 1; i++)
            {
                if (!IsTableRow(lines[i]) || !IsSeparatorRow(lines[i + 1])) continue;

                string firstColumn = lines[i].Trim().Trim('|').Split('|')[0].Trim().ToLowerInvariant();
                if (forbidden.Contains(firstColumn))
                {
                    offenders.Add($"{relative}:{i + 1} → | {firstColumn} | ...");
                }
            }
        }

        Assert.True(offenders.Count == 0,
            "SKILL.md grew a hand-written contract table again (use describe_capabilities / the wire spec): "
                + string.Join("; ", offenders));
    }

    static bool IsTableRow(string line) => line.TrimStart().StartsWith("|", StringComparison.Ordinal);

    static bool IsSeparatorRow(string line) =>
        Regex.IsMatch(line.Trim(), @"^\|(\s*:?-{2,}:?\s*\|)+$");

    /// <summary>
    /// task 8.2:判断规则必须留下。删表格时顺手把这些也删了,是这次改动最容易犯的错 ——
    /// 它们看起来像"文档里的散文",实际是 agent 唯一的行为约束。
    /// </summary>
    [Fact]
    public void HarnessDoc_KeepsTheJudgementRules()
    {
        string harness = File.ReadAllText(Path.Combine(RepoRoot, "skills", "aimo", "SKILL.md"));

        // ① 优先走 operation 的三条理由。**顺序本身**由 HarnessDoc_StatesTheThreeRungLaneOrder
        // 按结构校验 —— 这里不再钉整句英文原文,那种断言挡得住排版、挡不住语义漂移。
        Assert.Contains("validated before it touches the document", harness, StringComparison.Ordinal);
        Assert.Contains("undo scoping", harness, StringComparison.Ordinal);
        Assert.Contains("grounding", harness, StringComparison.Ordinal);

        // ② describe_capabilities 是唯一真源。
        Assert.Contains("Discovery is the only source of truth", harness, StringComparison.Ordinal);
        Assert.Contains("describe_capabilities", harness, StringComparison.Ordinal);

        // ③ fail-fast 铁律。
        Assert.Contains("Fail-fast", harness, StringComparison.Ordinal);
        Assert.Contains("never fall back to editing the local", harness, StringComparison.OrdinalIgnoreCase);

        // ④ 目标歧义的处置顺序。
        Assert.Contains("gh_get_canvas_state", harness, StringComparison.Ordinal);
        Assert.Contains("Never guess a target", harness, StringComparison.Ordinal);
    }

    /// <summary>
    /// fail-fast **必须保持有条件**,不许退回成一刀切的「失败就停」。
    ///
    /// 这条是踩出来的:2026-08-21 一个 agent 拿到 `CompileFailed`（`LoftType.Smooth` 在当前
    /// RhinoCommon 上不存在）后停下来请人批准把它改成 `LoftType.Normal` —— 它**照着文档做对了**,
    /// 而文档把「代码没编译过」与「文档被改到一半」当成了同一件事。两者的风险恰好相反:
    /// 前者什么都没动,后者动了一半。规则的本意是「不许粉饰失败」,不是「不许修自己的代码」。
    ///
    /// 判据钉在**区分**上而不是某句措辞上:文档必须同时讲到「没碰到文档」与「碰到了文档」两种情形,
    /// 并把判断权交给报告里的字段。只断言出现过 "Fail-fast" 挡不住把整段简化回去。
    /// </summary>
    [Fact]
    public void HarnessDoc_KeepsFailFastConditionalRatherThanABlanketStop()
    {
        string harness = File.ReadAllText(Path.Combine(RepoRoot, "skills", "aimo", "SKILL.md"));

        Assert.Contains("Fail-fast", harness, StringComparison.Ordinal);

        // ① 两种情形都要在场,否则 agent 只会看到"停"。
        Assert.Contains("did the run reach the document", harness, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("before it reached the document", harness, StringComparison.OrdinalIgnoreCase);

        // ② 必须明说「没碰到文档就自己修、再跑」,而不是留给读者推断。
        Assert.Contains("fix the cause and run it again", harness, StringComparison.OrdinalIgnoreCase);

        // ③ 判断权归报告字段,不归这份散文。
        Assert.Contains("CompilationPhase", harness, StringComparison.Ordinal);

        // ④ 反面:不许再出现「失败即终态、一律停」那种无条件表述。
        Assert.DoesNotContain("a failed run is terminal", harness, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// 两个发现面都必须被讲清,而且必须讲清**它们互不代言**。
    ///
    /// 这条挡的是一次真实事故:文档曾说离线算子用 `describe_capabilities` 发现 ——
    /// 那句话跨不了进程,照做的 agent 找不到算子,于是判定"功能不存在"并放弃,
    /// 而文件就躺在那里可读。删掉这段解释比删掉一张表更难被发现,因为它读起来像散文。
    /// </summary>
    [Fact]
    public void HarnessDoc_ExplainsBothDiscoverySurfacesAndThatNeitherAggregates()
    {
        string harness = File.ReadAllText(Path.Combine(RepoRoot, "skills", "aimo", "SKILL.md"));

        // 两个面各自被点名。大小写不同的是两个不同的东西:操作 vs 第一跳动词。
        Assert.Contains("describe_capabilities", harness, StringComparison.Ordinal);
        Assert.Contains("DescribeCapabilities", harness, StringComparison.Ordinal);

        // 关键不是"提到了",而是"说明了互不代言" —— 否则 agent 只会问一个就下结论。
        Assert.Contains("neither speaks for the other", harness, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("Ask both", harness, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// 句柄失效后的处置规则必须留下。它是**判断规则**,不是清单 ——
    /// 四种成因共用一个错误码,而调用方分辨不出也不需要分辨:恢复动作对四种都一样。
    /// 没有这条,agent 会反复重发那个已死的句柄。
    /// </summary>
    [Fact]
    public void HarnessDoc_SaysHowToRecoverFromAnExpiredHandle()
    {
        string harness = File.ReadAllText(Path.Combine(RepoRoot, "skills", "aimo", "SKILL.md"));

        Assert.Contains("TargetHandleExpired", harness, StringComparison.Ordinal);
        // 恢复动作要具体到"不带 targetRef 重发" —— 只断言出现过 "without" 之类的常见词,
        // 等于写了一条永远为真的断言。
        Assert.Contains("`Execute` **without** `targetRef`", harness, StringComparison.Ordinal);
        Assert.Contains("There is no rebind operation", harness, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// 从标题行取一节:直到下一个同级或更高级标题为止。
    ///
    /// 按**节**判定而不是全文判定 —— 否则文档别处偶然提到 "C#" 就能让顺序断言假绿。
    /// 标题按**解析后的文本相等**匹配,不按后缀匹配:后缀匹配会把 "### Historical Lane precedence"
    /// 也认成目标节。围栏代码块内的行不算标题 —— 示例里的 "## ..." 既能被误选为节首,
    /// 也能把真的那一节提前截断。
    /// </summary>
    static string[] SectionLines(string text, string heading)
    {
        string[] lines = text.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
        bool[] isHeading = new bool[lines.Length];
        int[] depth = new int[lines.Length];
        bool fenced = false;

        for (int i = 0; i < lines.Length; i++)
        {
            string line = lines[i];
            if (line.TrimStart().StartsWith("```", StringComparison.Ordinal)) { fenced = !fenced; continue; }
            if (fenced) continue;

            string trimmed = line.TrimStart(' ');
            if (line.Length - trimmed.Length > 3) continue;        // CommonMark: 缩进 >3 空格不是标题
            int hashes = trimmed.TakeWhile(c => c == '#').Count();
            if (hashes == 0 || hashes > 6) continue;
            if (trimmed.Length > hashes && trimmed[hashes] != ' ') continue;   // "###Lane" 不是标题

            isHeading[i] = true;
            depth[i] = hashes;
        }

        int start = -1;
        for (int i = 0; i < lines.Length; i++)
        {
            if (isHeading[i] && HeadingText(lines[i]) == heading) { start = i; break; }
        }
        if (start < 0) return Array.Empty<string>();

        int end = lines.Length;
        for (int i = start + 1; i < lines.Length; i++)
        {
            if (isHeading[i] && depth[i] <= depth[start]) { end = i; break; }
        }
        return lines.Skip(start).Take(end - start).ToArray();
    }

    /// <summary>剥掉前后的 <c>#</c> 与空白,以及收尾标点 —— "### Lane precedence:" 与它是同一节。</summary>
    static string HeadingText(string line) =>
        line.Trim().Trim('#').Trim().TrimEnd(':', '：', '.').Trim();

    static int HeadingCount(string text, string heading) =>
        text.Replace("\r\n", "\n").Split('\n')
            .Count(line => line.TrimStart().StartsWith("#", StringComparison.Ordinal)
                        && HeadingText(line) == heading);

    const string LaneHeading = "Lane precedence";

    /// <summary>
    /// 车道顺序是三级的:具名算子 → C# → 逃生舱。
    ///
    /// 判的是**编号列表的每一档说的是什么**,不是关键词在全节里的先后。
    /// 后者能被一句提前出现的诱饵绕过,也拦不住偷偷加出第四档 —— codex 在评审里两条都点了出来。
    ///
    /// 改写措辞不该判红,把 Python 挪回首选一侧才该判红 —— 而后者正是 2026-08-20 那次失败的成因:
    /// 文档把「running RhinoScript Python」与建对象、查文档并列写在首选一侧,
    /// 于是 agent 先写 Python、再写本地胶水搬 GUID。
    /// </summary>
    [Fact]
    public void HarnessDoc_StatesTheThreeRungLaneOrder()
    {
        string[] section = SectionLines(
            File.ReadAllText(Path.Combine(RepoRoot, SharedContractDoc)), LaneHeading);
        Assert.True(section.Length > 0, $"{SharedContractDoc} has no '{LaneHeading}' section.");

        string[] rungs = Rungs(section);
        Assert.True(rungs.Length == 3,
            $"The lane order must have exactly three rungs; found {rungs.Length}.");

        AssertRung(rungs[0], "operation", StringComparison.OrdinalIgnoreCase, "first rung: a named operation");
        AssertRung(rungs[1], "C#", StringComparison.Ordinal, "second rung: the compiled C# lane");
        AssertRung(rungs[2], "escape hatch", StringComparison.OrdinalIgnoreCase, "third rung: the escape hatch");
    }

    /// <summary>把一节里的编号列表拆成各档的正文(含其后的续行)。</summary>
    static string[] Rungs(string[] section)
    {
        var rungs = new List<string>();
        var current = new List<string>();
        foreach (string line in section)
        {
            if (Regex.IsMatch(line, @"^\d+\.\s"))
            {
                if (current.Count > 0) rungs.Add(string.Join(" ", current));
                current = new List<string> { line };
            }
            else if (current.Count > 0 && line.StartsWith("   ", StringComparison.Ordinal))
            {
                current.Add(line.Trim());
            }
            else if (current.Count > 0)
            {
                rungs.Add(string.Join(" ", current));
                current.Clear();
            }
        }
        if (current.Count > 0) rungs.Add(string.Join(" ", current));
        return rungs.ToArray();
    }

    /// <summary>
    /// 先判「在不在」再判「对不对」—— 否则删掉一档时报的是「顺序错了」,指向完全错误的修法。
    ///
    /// 匹配前把连字符归一成空格:"escape-hatch" 与 "escape hatch" 是同一个词,
    /// 让守卫因为作者的连字符习惯而判红,是在惩罚排版而不是在守语义。
    /// </summary>
    static void AssertRung(string rung, string token, StringComparison how, string what)
    {
        string flattened = rung.Replace('-', ' ').Replace('\u2011', ' ');
        Assert.True(flattened.Contains(token, how),
            $"The {what} never mentions '{token}'. Rung text was: {rung.Trim()}");
    }

    /// <summary>
    /// 逃生舱要走,得有人**明确要**。这条件比顺序更容易在改写中掉,因为它读起来像补充说明。
    ///
    /// 否定句不算数:"A human need not explicitly request it" 同样含 human 与 explicit,
    /// 却把规则说反了。codex 在评审里点了这条绕法。
    /// </summary>
    [Fact]
    public void HarnessDoc_KeepsTheExplicitRequestCondition()
    {
        string[] section = SectionLines(
            File.ReadAllText(Path.Combine(RepoRoot, SharedContractDoc)), LaneHeading);
        Assert.True(section.Length > 0, $"{SharedContractDoc} has no '{LaneHeading}' section.");

        string[] claims = string.Join(" ", section).Split('.')
            .Where(sentence => sentence.Contains("human", StringComparison.OrdinalIgnoreCase)
                            && sentence.Contains("explicit", StringComparison.OrdinalIgnoreCase))
            .ToArray();

        bool Negates(string sentence) => Regex.IsMatch(sentence, @"\bnot\b|\bnever\b|n't", RegexOptions.IgnoreCase);

        Assert.True(claims.Any(claim => !Negates(claim)),
            $"{SharedContractDoc} no longer states affirmatively that the escape hatch needs an explicit human request.");

        // 只要求「有一句说对了」是不够的:再插一句相反的,读者按哪句都说得通,而守卫仍是绿的。
        // 一份自相矛盾的规则比没有规则更糟 —— 它让每种做法都能引到条文。
        string[] contradictions = claims.Where(Negates).ToArray();
        Assert.True(contradictions.Length == 0,
            "The lane section both requires and waives the explicit human request: "
            + string.Join(" / ", contradictions.Select(c => c.Trim())));
    }

    /// <summary>
    /// 顺序**只被陈述一次**。
    ///
    /// 它原先散在三份文档里,只有共享那份被守着 —— 另外两份各自表述,其中一份把 Python
    /// 写进了首选。一份判断规则有三个副本,就等于没有规则:改了一处的人不会知道还有两处。
    ///
    /// 判据不看标题名:换个标题就能重述一遍,那是评审里点出来的绕法。改为
    /// **凡提到 C# 车道的技能文档都必须把顺序指出去** —— 这条同时覆盖了原先漏掉的 composer。
    /// </summary>
    [Fact]
    public void OnlyTheHarnessDocStatesTheLaneOrder()
    {
        var offenders = new List<string>();

        foreach (string path in SkillDocs())
        {
            string relative = Path.GetRelativePath(RepoRoot, path).Replace('\\', '/');
            string text = File.ReadAllText(path);
            int declarations = HeadingCount(text, LaneHeading);

            if (relative == SharedContractDoc)
            {
                if (declarations != 1)
                {
                    offenders.Add($"{relative} must state the lane order exactly once; found {declarations} sections.");
                }
                continue;
            }

            if (declarations > 0)
            {
                offenders.Add($"{relative} states the lane order itself; it must defer to {SharedContractDoc}.");
                continue;
            }

            // 提到 C# 车道就意味着它在谈车道选择 —— 那它必须把顺序指出去,而不是自己再讲一遍。
            if (!text.Contains("C# lane", StringComparison.Ordinal)) continue;

            if (!text.Contains("../aimo/SKILL.md", StringComparison.Ordinal)
                || !text.Contains(LaneHeading, StringComparison.Ordinal))
            {
                offenders.Add($"{relative} discusses the C# lane without pointing at {SharedContractDoc}'s '{LaneHeading}'.");
            }
        }

        Assert.True(offenders.Count == 0, string.Join("\n", offenders));
    }

    /// <summary>
    /// 退出码与响应文件是**传输细节**,不是契约。写进文档就把调用方绑在一种传输上,
    /// 而这次改动的全部目的正是让调用方不必知道底下是管道、CLI 还是别的什么。
    /// </summary>
    [Fact]
    public void SkillDocs_DoNotStateExitCodesOrResponseFilesAsTheContract()
    {
        var offenders = new List<string>();

        foreach (string path in SkillDocs())
        {
            string[] lines = File.ReadAllLines(path);
            for (int i = 0; i < lines.Length; i++)
            {
                string line = lines[i];
                if (Regex.IsMatch(line, @"`0`\s*success", RegexOptions.IgnoreCase)
                    || Regex.IsMatch(line, @"non-zero exit", RegexOptions.IgnoreCase)
                    || line.Contains("ResponsePath", StringComparison.Ordinal))
                {
                    offenders.Add($"{Path.GetRelativePath(RepoRoot, path)}:{i + 1} → {line.Trim()}");
                }
            }
        }

        Assert.True(offenders.Count == 0,
            "SKILL.md states a transport detail as the contract: " + string.Join("; ", offenders));
    }

    /// <summary>
    /// 把每个 shell 代码块里的续行(`\` 结尾)拼回一条命令。示例都是多行写的,
    /// 逐行找 flag 会把同一条命令的两半当成两条,于是"缺 flag"永远告警、"带了 flag"永远漏检。
    /// </summary>
    /// <summary>
    /// 参考客户端的文件名。三份实现(C# / Python / TypeScript)对服务端的承诺是同一份,
    /// 所以文档里无论示范哪一份,示例都要受同样的检查。
    /// </summary>
    static readonly string[] ClientFileNames = { "aimo_router_client.py", "aimo-router-client.ts" };

    static IEnumerable<(int Line, string Command)> ClientInvocations(string[] lines)
    {
        for (int i = 0; i < lines.Length; i++)
        {
            // 认两个参考客户端的文件名,不只认 Python 那个。
            // 否则把示例改成 TypeScript 客户端就等于**静默关掉**下面两条守卫 ——
            // 文档看起来还在被检查,实际上一条示例都没被看过。
            // 换客户端是可以的,悄悄换掉守卫的视野不行。
            if (!ClientFileNames.Any(name => lines[i].Contains(name, StringComparison.Ordinal))
                && !Regex.IsMatch(lines[i], @"^\s*\$client\b")) continue;

            int start = i;
            var joined = new System.Text.StringBuilder();
            while (true)
            {
                string line = lines[i].TrimEnd();
                bool continues = line.EndsWith('\\');
                joined.Append(continues ? line[..^1] : line).Append(' ');
                if (!continues || i + 1 >= lines.Length) break;
                i++;
            }
            yield return (start + 1, joined.ToString());
        }
    }

    /// <summary>只读操作的命名前缀。它们不推进世代,因此不需要 `--expected-generation`。</summary>
    static readonly string[] ReadOnlyPrefixes = ["describe_", "get_", "list_", "gh_get_", "gh_list_"];

    /// <summary>
    /// 缺陷 11.4 的文档面:文档教调用方"把 `targetHandle` 一路带回来",却在示例里省掉
    /// `--agent-id` —— 而 resume 按 `(ControlSessionId, AgentId)` 解析,
    /// 且 router 现在**在建会话之前**就拒绝空 `AgentId`。
    /// 照着这种示例走的 agent 每一次调用都会被拒。
    /// </summary>
    [Fact]
    public void SkillDocs_EveryClientInvocationCarriesAnAgentId()
    {
        var offenders = new List<string>();

        foreach (string path in SkillDocs())
        {
            foreach ((int line, string command) in ClientInvocations(File.ReadAllLines(path)))
            {
                if (!Regex.IsMatch(command, @"\b(execute|operation|compose)\b")) continue;
                if (command.Contains("--agent-id", StringComparison.Ordinal)) continue;
                offenders.Add($"{Path.GetRelativePath(RepoRoot, path)}:{line}");
            }
        }

        Assert.True(offenders.Count == 0,
            "A documented invocation omits --agent-id; the router refuses it before creating a "
            + "session, so the example cannot work as written: " + string.Join("; ", offenders));
    }

    /// <summary>
    /// 缺陷 13.3:mutating 操作的示例漏掉 `--expected-generation`,而同一份文档十几行之后
    /// 才说它必填 —— AI 照抄必然 `TargetGenerationMismatch`。
    ///
    /// **判据是启发式的**:按操作名前缀认只读。真源是注册表的 `Mutability`,
    /// 但那住在只能在 Windows 上编译的插件工程里,这条守卫要在 Linux 上跑。
    /// 代价是新增一个不带已知只读前缀的只读操作会误报 —— 那时把前缀补进
    /// <see cref="ReadOnlyPrefixes"/> 即可,别把这条守卫删掉。
    /// </summary>
    [Fact]
    public void SkillDocs_MutatingOperationExamplesCarryAnExpectedGeneration()
    {
        var offenders = new List<string>();

        foreach (string path in SkillDocs())
        {
            foreach ((int line, string command) in ClientInvocations(File.ReadAllLines(path)))
            {
                Match op = Regex.Match(command, @"--operation\s+([A-Za-z_][A-Za-z0-9_]*)");
                if (!op.Success) continue;

                string name = op.Groups[1].Value;
                if (ReadOnlyPrefixes.Any(p => name.StartsWith(p, StringComparison.Ordinal))) continue;
                if (command.Contains("--expected-generation", StringComparison.Ordinal)) continue;

                offenders.Add($"{Path.GetRelativePath(RepoRoot, path)}:{line} → {name}");
            }
        }

        Assert.True(offenders.Count == 0,
            "A documented mutating operation omits --expected-generation and would fail with "
            + "TargetGenerationMismatch if copied verbatim: " + string.Join("; ", offenders));
    }
}
