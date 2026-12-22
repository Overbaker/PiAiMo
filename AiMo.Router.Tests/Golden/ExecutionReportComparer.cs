// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Reflection;
using System.Text.RegularExpressions;
using AiMo.Common.Execution;
using AiMo.Common.Targeting;

namespace AiMo.Router.Tests.Golden;

/// <summary>一处差异。<see cref="Path"/> 定位到具体字段,而不是"报告不相等"。</summary>
public sealed record ReportDifference(string Path, string Expected, string Actual)
{
    public override string ToString() => $"{Path}: expected [{Expected}] but got [{Actual}]";
}

/// <summary>字段的比对方式。**每个字段必须显式属于其中之一** —— 没有"默认跳过"。</summary>
public enum FieldTreatment
{
    /// <summary>逐字比对。</summary>
    Verbatim = 0,

    /// <summary>规范化(抹掉产物路径、GUID、行尾)之后逐字比对。</summary>
    Normalized = 1,

    /// <summary>只比形状:计数、截断标记、有无 —— 具体值每次运行都不同,但量级必须一致。</summary>
    Shape = 2,

    /// <summary>具名豁免。**必须写出理由**。</summary>
    Exempt = 3,
}

public sealed record FieldRule(FieldTreatment Treatment, string Reason);

/// <summary>
/// 黄金输出回归快照的逐字段比对器。
///
/// 它只比较 Router 当前输出与录制时快照,用于发现输出回归;已经不存在可供它证明等价性的外部对照物。
///
/// **设计上不允许"笼统跳过"**:比对器不是逐个 <c>if</c> 写出来的,而是先用反射枚举
/// <see cref="ExecutionReport"/> 的全部公开实例属性,再要求每一个都在
/// <see cref="ReportRules"/> 里有一条明确规则。新加一个字段而忘了给它定规则 —— 守卫直接变红。
/// 反过来,一个"跳过一切没想到的字段"的比对器会随着契约演进悄悄退化成一句
/// <c>Assert.True(true)</c>,而它看起来一直是绿的。
/// </summary>
public static class ExecutionReportComparer
{
    /// <summary>
    /// 每个字段一条规则,豁免逐条写明理由。
    ///
    /// 判据只有一条:**这个字段承载的是"运行时做了什么决定",还是"这次运行碰巧是哪一次"?**
    /// 前者必须逐字相等,后者不可能相等。介于两者之间的(数量、截断)比形状。
    /// </summary>
    public static IReadOnlyDictionary<string, FieldRule> ReportRules { get; } = new Dictionary<string, FieldRule>(StringComparer.Ordinal)
    {
        ["SchemaVersion"] = new(FieldTreatment.Verbatim, ""),
        ["Status"] = new(FieldTreatment.Verbatim, ""),
        ["Success"] = new(FieldTreatment.Verbatim, ""),
        ["CompileSucceeded"] = new(FieldTreatment.Verbatim, ""),
        ["CompilationPhase"] = new(FieldTreatment.Verbatim, ""),
        ["ErrorCode"] = new(FieldTreatment.Verbatim, ""),
        ["WindowShown"] = new(FieldTreatment.Verbatim, ""),
        ["ResultType"] = new(FieldTreatment.Verbatim, ""),
        ["ConversationId"] = new(FieldTreatment.Verbatim, ""),

        // 诊断与输出里嵌着临时产物路径与新生成的 GUID。抹掉这两类之后必须逐字相等 ——
        // 编译诊断是**编译器的判断**,一个字都不该因为换了执行方式而变。
        ["CompileDiagnostics"] = new(FieldTreatment.Normalized, ""),
        ["Prints"] = new(FieldTreatment.Normalized, ""),
        ["Warnings"] = new(FieldTreatment.Normalized, ""),
        ["ResultText"] = new(FieldTreatment.Normalized, ""),
        ["Summary"] = new(FieldTreatment.Normalized, ""),

        ["RunId"] = new(FieldTreatment.Exempt,
            "每次重放新生成。端到端一致性由「报告的 RunId == 请求的 RunId」单独断言,不在这里比。"),
        ["ErrorDetail"] = new(FieldTreatment.Exempt,
            "契约明写 ErrorDetail 是自由文本、可以变;稳定的是 ErrorCode。拿它逐字比对等于把" +
            "「换了句措辞」判成回归,那会逼人去放宽整个比对器。非空性由不变量另行保证。"),
        ["Timings"] = new(FieldTreatment.Exempt,
            "耗时本来就该不同 —— router 快一个数量级正是本次改动的目的。"),

        ["TargetHandle"] = new(FieldTreatment.Shape,
            "handle 的 h/d/t/s 是运行期身份且每次会话不同；但有无、kind 与文档/组件段是否适用必须一致。"),
        ["TargetInfo"] = new(FieldTreatment.Shape,
            "文档/组件的运行期 id 每个 Rhino 会话都不同,世代随每次运行递增;比的是身份的有无与名字。"),
        ["Effects"] = new(FieldTreatment.Shape,
            "新建对象的 id 每次运行都是新的,但**数量与截断标记必须一致** —— 那才是「做了多少事」。"),
        ["Grounding"] = new(FieldTreatment.Shape,
            "快照随文档当时的状态而变;比的是有无与告警条数。"),
        ["UndoInfo"] = new(FieldTreatment.Shape,
            "RunId 每次不同;比的是 Complete 与 Label。"),
        ["Payload"] = new(FieldTreatment.Shape,
            "operation 的 typed 结果里嵌着新生成的 id。比的是键的结构 **加上规范化之后的叶子值** ——" +
            "只比结构会让 {\"count\":3} 与 {\"count\":0} 判成等价,而那正是最该盯住的输出。"),
        ["InputRequest"] = new(FieldTreatment.Shape,
            "InputRequestId 每次提问新铸、ExpiresUtc 是签发时刻加十分钟、TargetGeneration 随文档递增 ——" +
            "三者都不可逐字比。比的是**有无**,以及问了哪些 Key(排序后) —— " +
            "问题的提法可以改措辞,问的是哪几件事不能变。"),
    };

    /// <summary><see cref="SkillRunTargetInfo"/> 的字段同样逐个定规则,不留"其余不管"。</summary>
    public static IReadOnlyDictionary<string, FieldRule> TargetRules { get; } = new Dictionary<string, FieldRule>(StringComparer.Ordinal)
    {
        ["DocumentName"] = new(FieldTreatment.Verbatim, ""),

        // AiMoGH 的昵称带一个 `[F4]` 前缀,那两位十六进制就是 InstanceId 的首字节 ——
        // 也就是说这两个字段把一个**已被判定为"只比有无"**的身份(见下面的 InstanceId)
        // 又以文本形式带了进来。逐字比对它们等于绕过那条规则:组件每次会话新建,
        // 前缀必然不同,于是每次重放都报一次与行为无关的差异。规范化只抹这个前缀,
        // 名字本身(`AiMoGH`)照旧逐字相等。
        ["ComponentName"] = new(FieldTreatment.Normalized, ""),
        ["DisplayTag"] = new(FieldTreatment.Normalized, ""),
        ["DocumentPath"] = new(FieldTreatment.Normalized, ""),

        ["RhinoDocumentId"] = new(FieldTreatment.Shape, "运行期身份,每个 Rhino 会话不同;比的是有无。"),
        ["DocumentId"] = new(FieldTreatment.Shape, "同上。"),
        ["InstanceId"] = new(FieldTreatment.Shape, "同上。"),

        ["TargetGeneration"] = new(FieldTreatment.Exempt,
            "世代随每次 mutating run 递增,重放时必然大于录制时。它是乐观并发的输入,不是行为的输出。"),
    };

    public static IReadOnlyList<ReportDifference> Compare(ExecutionReport expected, ExecutionReport actual)
    {
        ArgumentNullException.ThrowIfNull(expected);
        ArgumentNullException.ThrowIfNull(actual);

        var differences = new List<ReportDifference>();
        foreach (PropertyInfo property in PublicPropertiesOf<ExecutionReport>())
        {
            FieldRule rule = ReportRules[property.Name];
            if (rule.Treatment == FieldTreatment.Exempt) continue;

            object? left = property.GetValue(expected);
            object? right = property.GetValue(actual);

            switch (property.Name)
            {
                case "TargetHandle":
                    CompareTargetHandle(left as string, right as string, differences);
                    break;
                case "TargetInfo":
                    CompareTarget(left as SkillRunTargetInfo, right as SkillRunTargetInfo, differences);
                    break;
                case "Effects":
                    CompareEffects(left as EffectSet, right as EffectSet, differences);
                    break;
                case "Grounding":
                    CompareGrounding(left as GroundingSummary, right as GroundingSummary, differences);
                    break;
                case "UndoInfo":
                    CompareUndo(left as UndoInfo, right as UndoInfo, differences);
                    break;
                case "Payload":
                    CompareShape($"Payload", left as Newtonsoft.Json.Linq.JToken, right as Newtonsoft.Json.Linq.JToken, differences);
                    break;
                case "InputRequest":
                    CompareInputRequest(left as InputRequest, right as InputRequest, differences);
                    break;
                default:
                    CompareValue(property.Name, left, right, rule.Treatment, differences);
                    break;
            }
        }
        return differences;
    }

    /// <summary>
    /// 比有无,以及问了哪些 <see cref="InputQuestion.Key"/>(排序后)。
    ///
    /// id / 过期时刻 / 世代三者每次都不同,逐字比只会把每一次重放判成回归。
    /// 但**问了哪几件事**必须一致 —— 只比"有没有提问"会让"问了 A" 与 "问了 B" 判成等价,
    /// 而那正是这个字段唯一值得盯的东西。
    /// </summary>
    static void CompareInputRequest(
        InputRequest? expected, InputRequest? actual, List<ReportDifference> differences)
    {
        if (expected == null || actual == null)
        {
            if ((expected == null) != (actual == null))
            {
                differences.Add(new ReportDifference(
                    "InputRequest.Presence", expected == null ? "absent" : "present",
                    actual == null ? "absent" : "present"));
            }
            return;
        }

        // 逐元素比,**不拼成一个串**:`["a,b","c"]` 与 `["a","b,c"]` 用逗号连接后完全相同,
        // 那种编码不是单射 —— 与摘要那边坚持长度前缀元组是同一条理由。
        string[] Keys(InputRequest request) =>
            (request.Questions ?? Array.Empty<InputQuestion>())
                .Select(question => question.Key ?? "")
                .OrderBy(key => key, StringComparer.Ordinal)
                .ToArray();

        string[] expectedKeys = Keys(expected);
        string[] actualKeys = Keys(actual);
        if (!expectedKeys.SequenceEqual(actualKeys, StringComparer.Ordinal))
        {
            differences.Add(new ReportDifference(
                "InputRequest.Keys",
                string.Join(" | ", expectedKeys), string.Join(" | ", actualKeys)));
        }
    }

    static void CompareTargetHandle(
        string? expected, string? actual, List<ReportDifference> differences)
    {
        // 非空却解析不了的 handle **两边各自单独判死**,不参与形状比对。
        // 若把它们都归成 "invalid" 再比,两个各自违规、内容完全不同的串会因为"同样非法"而判相等 ——
        // 那正好放过了"严格解析"这条要求上的回归(spec:非规范形式一律拒绝)。
        bool expectedIsCanonical = ReportCanonicality("TargetHandle.Expected", expected, differences);
        bool actualIsCanonical = ReportCanonicality("TargetHandle.Actual", actual, differences);
        if (!expectedIsCanonical || !actualIsCanonical)
        {
            return;
        }

        string expectedShape = TargetHandleShape(expected);
        string actualShape = TargetHandleShape(actual);
        if (!string.Equals(expectedShape, actualShape, StringComparison.Ordinal))
        {
            differences.Add(new ReportDifference("TargetHandle.Shape", expectedShape, actualShape));
        }
    }

    static bool ReportCanonicality(string path, string? text, List<ReportDifference> differences)
    {
        if (string.IsNullOrEmpty(text) || TargetHandle.TryParse(text, out _))
        {
            return true;
        }
        differences.Add(new ReportDifference(path, "a canonical handle or empty", text!));
        return false;
    }

    static string TargetHandleShape(string? text)
    {
        if (string.IsNullOrEmpty(text)) return "absent";
        TargetHandle.TryParse(text, out TargetHandle handle);
        return $"{handle.Kind}/document={handle.HasDocument}/component={handle.HasComponent}";
    }

    static void CompareValue(
        string path, object? left, object? right, FieldTreatment treatment, List<ReportDifference> differences)
    {
        if (left is string[] || right is string[])
        {
            string[] a = (left as string[]) ?? Array.Empty<string>();
            string[] b = (right as string[]) ?? Array.Empty<string>();
            if (a.Length != b.Length)
            {
                differences.Add(new ReportDifference($"{path}.Length", a.Length.ToString(), b.Length.ToString()));
                return;
            }
            for (int i = 0; i < a.Length; i++)
            {
                string expectedLine = treatment == FieldTreatment.Normalized ? Normalize(a[i]) : a[i];
                string actualLine = treatment == FieldTreatment.Normalized ? Normalize(b[i]) : b[i];
                if (!string.Equals(expectedLine, actualLine, StringComparison.Ordinal))
                {
                    differences.Add(new ReportDifference($"{path}[{i}]", expectedLine, actualLine));
                }
            }
            return;
        }

        RejectUncomparable(path, left);
        RejectUncomparable(path, right);

        string expectedText = Text(left, treatment);
        string actualText = Text(right, treatment);
        if (!string.Equals(expectedText, actualText, StringComparison.Ordinal))
        {
            differences.Add(new ReportDifference(path, expectedText, actualText));
        }
    }

    /// <summary>
    /// 只有**其 <c>ToString</c> 真的代表其值**的类型才能走文本比对。
    ///
    /// 不挡住的话,给报告加一个复杂类型字段再随手标成 <c>Verbatim</c>,比对的就是两个类型名 ——
    /// 它们永远相等,于是这个字段上的任何回归都被静静放过。
    /// 更糟的是完整性守卫仍然是绿的:字段**有**规则,只是那条规则什么也没在比。
    /// 宁可在这里炸掉,逼人去 <c>Compare</c> 的 switch 里写明它该怎么比。
    /// </summary>
    internal static void RejectUncomparable(string path, object? value)
    {
        if (value == null) return;

        Type type = value.GetType();
        bool comparable = type.IsPrimitive
            || type.IsEnum
            || value is string or decimal or Guid or DateTimeOffset or DateTime or TimeSpan
            || Nullable.GetUnderlyingType(type) != null;

        if (!comparable)
        {
            throw new InvalidOperationException(
                $"{path} is a {type.Name}: text comparison would compare type names, not values. "
                + "Give it an explicit branch in ExecutionReportComparer.Compare.");
        }
    }

    static string Text(object? value, FieldTreatment treatment)
    {
        string text = value?.ToString() ?? "";
        return treatment == FieldTreatment.Normalized ? Normalize(text) : text;
    }

    static void CompareTarget(
        SkillRunTargetInfo? expected, SkillRunTargetInfo? actual, List<ReportDifference> differences)
    {
        if (expected == null || actual == null)
        {
            if (expected != null || actual != null)
            {
                differences.Add(new ReportDifference(
                    "TargetInfo", expected == null ? "null" : "present", actual == null ? "null" : "present"));
            }
            return;
        }

        foreach (PropertyInfo property in PublicPropertiesOf<SkillRunTargetInfo>())
        {
            FieldRule rule = TargetRules[property.Name];
            if (rule.Treatment == FieldTreatment.Exempt) continue;

            object? left = property.GetValue(expected);
            object? right = property.GetValue(actual);

            if (rule.Treatment == FieldTreatment.Shape)
            {
                // 身份 id 的**有无**是行为,具体值不是:目标没解析出来与解析出了另一个,是两回事。
                bool leftPresent = left is Guid leftId && leftId != Guid.Empty;
                bool rightPresent = right is Guid rightId && rightId != Guid.Empty;
                if (leftPresent != rightPresent)
                {
                    differences.Add(new ReportDifference(
                        $"TargetInfo.{property.Name}.HasValue", leftPresent.ToString(), rightPresent.ToString()));
                }
                continue;
            }
            CompareValue($"TargetInfo.{property.Name}", left, right, rule.Treatment, differences);
        }
    }

    static void CompareEffects(EffectSet? expected, EffectSet? actual, List<ReportDifference> differences)
    {
        if (expected == null || actual == null)
        {
            if (expected != null || actual != null)
            {
                differences.Add(new ReportDifference(
                    "Effects", expected == null ? "null" : "present", actual == null ? "null" : "present"));
            }
            return;
        }

        Add("Effects.CreatedCount", expected.CreatedCount, actual.CreatedCount);
        Add("Effects.DeletedCount", expected.DeletedCount, actual.DeletedCount);
        Add("Effects.CreatedIdsTruncated", expected.CreatedIdsTruncated, actual.CreatedIdsTruncated);
        Add("Effects.DeletedIdsTruncated", expected.DeletedIdsTruncated, actual.DeletedIdsTruncated);
        // id 列表的**长度**仍要一致 —— 值可以变,数量不能。
        Add("Effects.CreatedIds.Length", expected.CreatedIds.Length, actual.CreatedIds.Length);
        Add("Effects.DeletedIds.Length", expected.DeletedIds.Length, actual.DeletedIds.Length);

        void Add(string path, object left, object right)
        {
            if (!Equals(left, right)) differences.Add(new ReportDifference(path, left.ToString()!, right.ToString()!));
        }
    }

    static void CompareGrounding(
        GroundingSummary? expected, GroundingSummary? actual, List<ReportDifference> differences)
    {
        if (expected == null || actual == null)
        {
            if (expected != null || actual != null)
            {
                differences.Add(new ReportDifference(
                    "Grounding", expected == null ? "null" : "present", actual == null ? "null" : "present"));
            }
            return;
        }
        if (expected.Warnings.Length != actual.Warnings.Length)
        {
            differences.Add(new ReportDifference(
                "Grounding.Warnings.Length", expected.Warnings.Length.ToString(), actual.Warnings.Length.ToString()));
        }
    }

    static void CompareUndo(UndoInfo? expected, UndoInfo? actual, List<ReportDifference> differences)
    {
        if (expected == null || actual == null)
        {
            if (expected != null || actual != null)
            {
                differences.Add(new ReportDifference(
                    "UndoInfo", expected == null ? "null" : "present", actual == null ? "null" : "present"));
            }
            return;
        }
        if (expected.Complete != actual.Complete)
        {
            differences.Add(new ReportDifference(
                "UndoInfo.Complete", expected.Complete.ToString(), actual.Complete.ToString()));
        }
        // 标签是 `"AiMo Skill Run " + RunId`,而 RunId 本身是豁免字段(每次运行必然不同)。
        // 逐字比对等于从后门把它比了一遍,于是每条样本都稳定地报一次假差异。
        // 规范化只抹掉其中的 guid,标签的**措辞**变了仍然报差异。
        if (!string.Equals(Normalize(expected.Label), Normalize(actual.Label), StringComparison.Ordinal))
        {
            differences.Add(new ReportDifference("UndoInfo.Label", expected.Label, actual.Label));
        }
    }

    /// <summary>
    /// 递归比 JSON:键的路径、值的种类,**以及规范化之后的叶子值**。
    ///
    /// 只比结构是不够的 —— 那样 <c>{"count":3}</c> 与 <c>{"count":0}</c> 会被判成等价,
    /// 而"这次操作做了几个对象"恰恰是 operation 最该被盯住的输出。
    /// 叶子值经同一套规范化(抹掉新生成的 id 与临时路径)再比:
    /// 变的 id 不会误报,变的数量一定会报。
    /// </summary>
    static void CompareShape(
        string path,
        Newtonsoft.Json.Linq.JToken? expected,
        Newtonsoft.Json.Linq.JToken? actual,
        List<ReportDifference> differences)
    {
        if (expected == null || actual == null)
        {
            if (expected != null || actual != null)
            {
                differences.Add(new ReportDifference(
                    path, expected == null ? "null" : "present", actual == null ? "null" : "present"));
            }
            return;
        }
        if (expected.Type != actual.Type)
        {
            differences.Add(new ReportDifference($"{path}.Type", expected.Type.ToString(), actual.Type.ToString()));
            return;
        }

        switch (expected)
        {
            case Newtonsoft.Json.Linq.JObject expectedObject:
                var actualObject = (Newtonsoft.Json.Linq.JObject)actual;
                string[] expectedKeys = expectedObject.Properties().Select(p => p.Name).OrderBy(x => x, StringComparer.Ordinal).ToArray();
                string[] actualKeys = actualObject.Properties().Select(p => p.Name).OrderBy(x => x, StringComparer.Ordinal).ToArray();
                if (!expectedKeys.SequenceEqual(actualKeys, StringComparer.Ordinal))
                {
                    differences.Add(new ReportDifference(
                        $"{path}.keys", string.Join(",", expectedKeys), string.Join(",", actualKeys)));
                    return;
                }
                foreach (string key in expectedKeys)
                {
                    CompareShape($"{path}.{key}", expectedObject[key], actualObject[key], differences);
                }
                break;

            case Newtonsoft.Json.Linq.JArray expectedArray:
                var actualArray = (Newtonsoft.Json.Linq.JArray)actual;
                if (expectedArray.Count != actualArray.Count)
                {
                    differences.Add(new ReportDifference(
                        $"{path}.Length", expectedArray.Count.ToString(), actualArray.Count.ToString()));
                    return;
                }
                for (int i = 0; i < expectedArray.Count; i++)
                {
                    CompareShape($"{path}[{i}]", expectedArray[i], actualArray[i], differences);
                }
                break;

            default:
                string expectedLeaf = Normalize(expected.ToString());
                string actualLeaf = Normalize(actual.ToString());
                if (!string.Equals(expectedLeaf, actualLeaf, StringComparison.Ordinal))
                {
                    differences.Add(new ReportDifference(path, expectedLeaf, actualLeaf));
                }
                break;
        }
    }

    static readonly Regex GuidPattern = new(
        @"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b", RegexOptions.Compiled);

    // 字符类里刻意排掉 `)` `]` `,` `;` —— 诊断的格式是 `(from: <path>)`,
    // 贪婪到把右括号连同其后的内容一起吞掉,就等于让规范化**掩盖真实差异**:
    // 同一行里路径之后的任何变化都会被一起抹平,而那正是这一层最不该做的事。
    static readonly Regex WindowsPathPattern = new(
        @"[A-Za-z]:\\[^\s""'<>|)\],;]*", RegexOptions.Compiled);

    static readonly Regex PosixTempPathPattern = new(
        @"/(?:tmp|var/folders)/[^\s""'<>|)\],;]*", RegexOptions.Compiled);

    // AiMoGH 昵称的 `[F4] AiMoGH` 前缀:那两位是 InstanceId 的首字节(实测 f44cec71…→[F4]、ef84660f…→[EF])。
    // **只锚在串首**,且只认两位十六进制加一个空格 —— 写宽一点(比如任意 `[...]`)就会连
    // 诊断里的 `[CS1002]` 一起抹掉,那正好是这一层最该保住的内容。
    static readonly Regex AiMoGhNicknamePattern = new(
        @"^\[[0-9A-Fa-f]{2}\] ", RegexOptions.Compiled);

    // 编译诊断的措辞是 **Roslyn 按进程界面语言产生的**:同一段坏代码在中文环境下是
    // `[CS1002] Line 19: 应输入 ;`,在英文环境下是 `[CS1002] Line 19: ; expected`(真机实测)。
    // 它不是 AiMo 的契约面,而且旧 CLI 与 Router 当年调的是同一个编译器 —— 文案不同永远不可能是
    // Router 的问题,只可能是跑测试的人 locale 不同。不抹掉它,这道门就依赖操作者的语言设置,
    // 换台机器就无故变红。
    // 保住的是**机器可读的那两段**:错误号与行号,它们仍然逐字比对。
    static readonly Regex CompilerDiagnosticProsePattern = new(
        @"^(?<head>\[CS\d+\] Line \d+: )(?<prose>[^\n]*?)(?<tail> \(from: [^\n]*)?$", RegexOptions.Compiled);

    /// <summary>
    /// 规范化:抹掉每次运行/每台机器必然不同的五类东西 —— 新生成的 GUID、临时产物路径、行尾、
    /// AiMoGH 昵称里那个由 InstanceId 派生的前缀、编译诊断里 Roslyn 按 locale 产生的措辞。
    /// 抹的是**已知会变的**,不是"看起来不一样的";剩下的每一个字符都必须相等。
    /// </summary>
    public static string Normalize(string? text)
    {
        if (string.IsNullOrEmpty(text)) return "";

        string normalized = text.Replace("\r\n", "\n");
        normalized = WindowsPathPattern.Replace(normalized, "<path>");
        normalized = PosixTempPathPattern.Replace(normalized, "<path>");
        normalized = GuidPattern.Replace(normalized, "<guid>");
        normalized = AiMoGhNicknamePattern.Replace(normalized, "<gh> ");
        normalized = CompilerDiagnosticProsePattern.Replace(normalized, "${head}<message>${tail}");
        return normalized.TrimEnd();
    }

    internal static PropertyInfo[] PublicPropertiesOf<T>() =>
        typeof(T).GetProperties(BindingFlags.Public | BindingFlags.Instance)
            .OrderBy(property => property.Name, StringComparer.Ordinal)
            .ToArray();
}
