// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text.RegularExpressions;
using AiMo.TestSupport;

namespace AiMo.Router.Tests;

/// <summary>
/// OpenSpec delta 的结构守卫（task 15.20）。
///
/// **为什么要有这条**：同一个错误在本仓犯了三遍 —— `aimo-router-first-hop` 的 `router-transport`、
/// `aimo-instance-handles-v3` 的 `target-handle` 与 `host-discovery`，都把 `MODIFIED` / `REMOVED`
/// 挂在**本 change 新建**的 capability 下。OpenSpec 对新 capability 只允许 `ADDED`：
/// `MODIFIED` / `RENAMED` 会**直接抛错中止归档**，`REMOVED` 则被静默忽略、
/// 留下一条与实现矛盾的活跃规范。
///
/// 三次都是人读出来的，而且每次都读漏了一部分。这条守卫把它变成机器判定。
/// </summary>
public class OpenSpecDeltaGuardTests
{
    static readonly string RepoRoot = RepoLayout.Root;

    static string ActiveSpecs => Path.Combine(RepoRoot, "openspec", "specs");
    static string Changes => Path.Combine(RepoRoot, "openspec", "changes");

    /// <summary>`### Requirement: <名字>`。OpenSpec 只对名字做 trim，故这里也只 trim。</summary>
    static readonly Regex RequirementHeader = new(@"^###\s*Requirement:\s*(.+?)\s*$", RegexOptions.Multiline);

    /// <summary>`## ADDED|MODIFIED|REMOVED|RENAMED Requirements` 之间的分段。</summary>
    static IEnumerable<(string Section, string Body)> Sections(string text)
    {
        string[] lines = text.Replace("\r\n", "\n").Split('\n');
        string current = "";
        var body = new List<string>();
        foreach (string line in lines)
        {
            Match m = Regex.Match(line, @"^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements\s*$");
            if (m.Success)
            {
                if (current.Length > 0) yield return (current, string.Join("\n", body));
                current = m.Groups[1].Value;
                body.Clear();
                continue;
            }
            if (current.Length > 0) body.Add(line);
        }
        if (current.Length > 0) yield return (current, string.Join("\n", body));
    }

    static HashSet<string> ActiveRequirementNames(string capability)
    {
        string path = Path.Combine(ActiveSpecs, capability, "spec.md");
        if (!File.Exists(path)) return new HashSet<string>(StringComparer.Ordinal);
        return RequirementHeader.Matches(File.ReadAllText(path))
            .Select(m => m.Groups[1].Value.Trim())
            .ToHashSet(StringComparer.Ordinal);
    }

    static bool CapabilityIsNew(string capability) =>
        !File.Exists(Path.Combine(ActiveSpecs, capability, "spec.md"));

    static IEnumerable<(string Change, string Capability, string Path)> Deltas()
    {
        if (!Directory.Exists(Changes)) yield break;
        foreach (string change in Directory.EnumerateDirectories(Changes).OrderBy(x => x, StringComparer.Ordinal))
        {
            if (Path.GetFileName(change) == "archive") continue;
            string specs = Path.Combine(change, "specs");
            if (!Directory.Exists(specs)) continue;
            foreach (string cap in Directory.EnumerateDirectories(specs).OrderBy(x => x, StringComparer.Ordinal))
            {
                string file = Path.Combine(cap, "spec.md");
                if (File.Exists(file)) yield return (Path.GetFileName(change), Path.GetFileName(cap), file);
            }
        }
    }

    /// <summary>
    /// 本 change 新建的 capability SHALL 只含 `ADDED`。
    /// `MODIFIED`/`RENAMED` 会让归档硬失败，`REMOVED` 会被静默忽略 —— 后者更坏，它不报错。
    /// </summary>
    [Fact]
    public void ANewCapability_CarriesOnlyAddedRequirements()
    {
        var offenders = new List<string>();

        foreach ((string change, string capability, string path) in Deltas())
        {
            if (!CapabilityIsNew(capability)) continue;

            foreach ((string section, _) in Sections(File.ReadAllText(path)))
            {
                if (section == "ADDED") continue;
                offenders.Add($"{change}/{capability}: '## {section} Requirements' on a capability that does not exist "
                    + "under openspec/specs/");
            }
        }

        Assert.True(offenders.Count == 0,
            "OpenSpec allows only ADDED for a capability this change creates; archiving these would fail or "
            + "silently drop the removal: " + string.Join("; ", offenders));
    }

    /// <summary>
    /// `MODIFIED` / `REMOVED` / `RENAMED FROM` 引用的 requirement 标题 SHALL 在活跃 spec 里**逐字**存在。
    ///
    /// OpenSpec 的名字归一只做 `trim()`，所以「无窗口执行」与「无窗口 CLI 执行」是两条不同的 requirement ——
    /// 差一个词就是 `MODIFIED failed ... not found`（已存在的 spec）或静默忽略（新建的 spec）。
    ///
    /// **已知局限**：判据是**当前**的活跃 specs。若两个 change 排队归档、且后者依赖前者改名后的标题，
    /// 这条会对后者误报。眼下没有这种情况；真出现时应当在这里显式登记那条依赖，而不是删掉守卫。
    /// </summary>
    [Fact]
    public void EveryModifiedOrRemovedRequirement_ExistsVerbatimInTheActiveSpec()
    {
        var offenders = new List<string>();

        foreach ((string change, string capability, string path) in Deltas())
        {
            if (CapabilityIsNew(capability)) continue;   // 新 capability 由上一条守卫管

            string text = File.ReadAllText(path);
            HashSet<string> active = ActiveRequirementNames(capability);

            // `RENAMED` 先于 `MODIFIED` 应用,且 OpenSpec **要求** MODIFIED 引用改名后的新标题
            // (`specs-apply.js:120-123` 明确禁止引用旧标题)。所以同一份 delta 里的 TO 名字
            // 也是合法的 MODIFIED 目标 —— 漏掉这一条,每一对正当的「改名 + 改内容」都会被误报。
            var renamedTo = Regex.Matches(text, @"^\s*-?\s*TO:\s*`?###\s*Requirement:\s*(.+?)`?\s*$", RegexOptions.Multiline)
                .Select(m => m.Groups[1].Value.Trim())
                .ToHashSet(StringComparer.Ordinal);

            foreach ((string section, string body) in Sections(text))
            {
                foreach (string name in ReferencedNames(section, body))
                {
                    if (active.Contains(name)) continue;
                    if (section == "MODIFIED" && renamedTo.Contains(name)) continue;
                    offenders.Add($"{change}/{capability} {section} -> '{name}' is not a requirement of the active spec");
                }
            }
        }

        Assert.True(offenders.Count == 0,
            "A delta references a requirement title that does not exist verbatim in the active spec: "
            + string.Join("; ", offenders));
    }

    /// <summary>`#### Scenario: <名字>`。与 requirement 名一样,OpenSpec 只按名字比对。</summary>
    static readonly Regex ScenarioHeader = new(@"^####\s*Scenario:\s*(.+?)\s*$", RegexOptions.Multiline);

    static List<string> ScenarioNames(string requirementBody) =>
        ScenarioHeader.Matches(requirementBody).Select(m => m.Groups[1].Value.Trim()).ToList();

    /// <summary>
    /// `MODIFIED` SHALL NOT 丢弃活跃 spec 里已有的 scenario（openspec **1.7.0 新增**的检查,
    /// `specs-apply.js:285-288`）。丢一条就整次归档中止。
    ///
    /// **这条守卫是踩出来的**：1.7.0 在 2026-08-05 会话中途装上,
    /// 于是当天早些时候"归档预演通过"的四份 delta 一夜之间全部变成会硬失败 ——
    /// 而 `openspec validate` 对它们始终是绿的。工具会升级,靠"上次验过"不算数。
    ///
    /// **判据是名字**,不是内容:要改一条 scenario 的措辞,保持它的名字;
    /// 而当那个名字**本身**已经变成假命题(例如「Operation kind 预留但未实现」),
    /// 正确做法是 `REMOVED` 旧 requirement + `ADDED` 一条新名字的,不要硬留一条错场景。
    /// </summary>
    [Fact]
    public void AModifiedRequirement_KeepsEveryScenarioTheActiveSpecAlreadyHas()
    {
        var offenders = new List<string>();

        foreach ((string change, string capability, string path) in Deltas())
        {
            if (CapabilityIsNew(capability)) continue;

            string activePath = Path.Combine(ActiveSpecs, capability, "spec.md");
            Dictionary<string, string> activeBodies = RequirementBodies(File.ReadAllText(activePath));

            string text = File.ReadAllText(path);
            var renamedBack = Regex.Matches(
                    text, @"FROM:\s*`?###\s*Requirement:\s*(.+?)`?\s*\r?\n\s*-?\s*TO:\s*`?###\s*Requirement:\s*(.+?)`?\s*$",
                    RegexOptions.Multiline)
                .ToDictionary(m => m.Groups[2].Value.Trim(), m => m.Groups[1].Value.Trim(), StringComparer.Ordinal);

            foreach ((string section, string body) in Sections(text))
            {
                if (section != "MODIFIED") continue;

                foreach ((string name, string incoming) in RequirementBodies(body))
                {
                    // 改名先于 MODIFIED 应用,所以要拿**改名前**那个标题去活跃 spec 里找场景。
                    string sourceName = renamedBack.TryGetValue(name, out string? from) ? from : name;
                    if (!activeBodies.TryGetValue(sourceName, out string? current)) continue;

                    List<string> kept = ScenarioNames(incoming);
                    foreach (string scenario in ScenarioNames(current).Where(s => !kept.Contains(s)))
                    {
                        offenders.Add($"{change}/{capability} '{name}' drops scenario '{scenario}'");
                    }
                }
            }
        }

        Assert.True(offenders.Count == 0,
            "A MODIFIED block drops a scenario the active spec still has; archive aborts on this: "
            + string.Join("; ", offenders));
    }

    /// <summary>按 `### Requirement:` 切块,返回 名字 → 该块正文(不含后续 `## ` 节)。</summary>
    static Dictionary<string, string> RequirementBodies(string text)
    {
        var result = new Dictionary<string, string>(StringComparer.Ordinal);
        string[] parts = Regex.Split(text.Replace("\r\n", "\n"), @"^(###\s*Requirement:\s*.+)$", RegexOptions.Multiline);

        for (int i = 1; i < parts.Length; i += 2)
        {
            string name = Regex.Replace(parts[i], @"^###\s*Requirement:\s*", "").Trim();
            string body = i + 1 < parts.Length ? parts[i + 1] : "";
            // 块止于下一个顶层节 —— 否则会把别的节的场景算进来。
            body = Regex.Split(body, @"^##\s+\w+\s+Requirements", RegexOptions.Multiline)[0];
            result[name] = body;
        }
        return result;
    }

    /// <summary>REMOVED 用裸列表，RENAMED 用 `FROM:`/`TO:`；两者与 ADDED/MODIFIED 的块结构不同。</summary>
    static IEnumerable<string> ReferencedNames(string section, string body)
    {
        switch (section)
        {
            case "MODIFIED":
                foreach (Match m in RequirementHeader.Matches(body)) yield return m.Groups[1].Value.Trim();
                break;

            case "REMOVED":
                foreach (Match m in RequirementHeader.Matches(body)) yield return m.Groups[1].Value.Trim();
                foreach (Match m in Regex.Matches(body, @"^\s*-\s*`?###\s*Requirement:\s*(.+?)`?\s*$", RegexOptions.Multiline))
                {
                    yield return m.Groups[1].Value.Trim();
                }
                break;

            case "RENAMED":
                // 只有 FROM 必须已存在;TO 是新名字,存在反而是冲突(由 OpenSpec 自己报)。
                foreach (Match m in Regex.Matches(body, @"^\s*-?\s*FROM:\s*`?###\s*Requirement:\s*(.+?)`?\s*$", RegexOptions.Multiline))
                {
                    yield return m.Groups[1].Value.Trim();
                }
                break;
        }
    }
}
