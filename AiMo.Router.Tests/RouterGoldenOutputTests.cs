// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Reflection;
using AiMo.Common.Execution;
using AiMo.Common.Session;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Router.Tests.Golden;
using Newtonsoft.Json.Linq;
using AiMo.TestSupport;

namespace AiMo.Router.Tests;

/// <summary>
/// 黄金输出比对器本身的自证。
///
/// 这份快照只回答「今天的 Router 是否仍产出与录制时相同的输出」,不再证明它与其他入口等价。
/// 因此比对器自己必须先被证明**既不放水也不误报**:自己比自己恒绿(否则每次重放都是假警报),
/// 而任何一个被比对的字段变了都必须变红
/// (否则它是一句伪装成检查的 <c>Assert.True(true)</c>)。
/// 后者是真正难的那一半 —— 一个什么都不比的比对器能轻松通过前者。
/// </summary>
public class RouterGoldenOutputTests
{
    static readonly string RepoRoot = RepoLayout.Root;

    static ExecutionReport Sample()
    {
        ExecutionReport report = ExecutionReport.Fault(
            Guid.NewGuid(), ExecutionStatus.Failed, SkillErrorCodes.CompileFailed, "detail text");
        report.ConversationId = "conv-1";
        report.CompileSucceeded = false;
        report.CompilationPhase = CompilationPhase.Failed;
        report.CompileDiagnostics = new[] { @"[CS1002] Line 3: ; expected (from: C:\Temp\a1b2c3d4-0000-0000-0000-000000000001.cs)" };
        report.Prints = new[] { "hello" };
        report.Warnings = new[] { "careful" };
        report.ResultType = "bool";
        report.ResultText = "true";
        report.Summary = "one compile error";
        report.WindowShown = false;
        report.TargetHandle = TargetHandle.Create(
            TargetKind.Grasshopper,
            Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), ControlSessionId.New()).Format();
        report.Payload = JObject.Parse("""{"id":"a1b2c3d4-0000-0000-0000-000000000002","count":3}""");
        report.Effects = new EffectSet { CreatedCount = 2, CreatedIds = new[] { Guid.NewGuid(), Guid.NewGuid() } };
        report.Grounding = new GroundingSummary { Summary = "s", Warnings = new[] { "w" } };
        report.UndoInfo = new UndoInfo { RunId = Guid.NewGuid(), Complete = false, Label = "run" };
        // 语义上 InputRequest 只随 InputRequired 出现，这里给 Failed 样本挂一个纯粹是为了让
        // 比对器那条分支**真的被执行到** —— 两边都是 null 时它比不到任何东西。
        report.InputRequest = new InputRequest
        {
            InputRequestId = Guid.NewGuid(),
            ExpiresUtc = DateTimeOffset.UnixEpoch.AddMinutes(10),
            TargetGeneration = 3,
            Questions = new[] { new InputQuestion { Key = "layer", Prompt = "Which layer?" } },
        };
        report.TargetInfo = new SkillRunTargetInfo
        {
            RhinoDocumentId = Guid.NewGuid(),
            DocumentId = Guid.NewGuid(),
            InstanceId = Guid.NewGuid(),
            TargetGeneration = 5,
            DocumentName = "model.3dm",
            DocumentPath = @"C:\Users\someone\model.3dm",
            ComponentName = "AiMoGH",
            DisplayTag = "tag",
        };
        report.Timings = new Timings { CompileMs = 12.5, RunMs = 40 };
        return report;
    }

    /// <summary>
    /// **每个字段都必须有一条规则。** 这条守卫是"笼统跳过即判失败"的落实方式:
    /// 给报告加一个字段而不决定它该怎么比,比对器就不再是完整的 —— 那时它会静静地放过新字段上的回归。
    /// </summary>
    [Fact]
    public void EveryReportFieldHasAnExplicitRule()
    {
        string[] uncovered = ExecutionReportComparer.PublicPropertiesOf<ExecutionReport>()
            .Select(property => property.Name)
            .Where(name => !ExecutionReportComparer.ReportRules.ContainsKey(name))
            .ToArray();

        Assert.True(uncovered.Length == 0,
            "ExecutionReport fields with no comparison rule: " + string.Join(", ", uncovered));

        string[] stale = ExecutionReportComparer.ReportRules.Keys
            .Where(name => ExecutionReportComparer.PublicPropertiesOf<ExecutionReport>().All(p => p.Name != name))
            .ToArray();
        Assert.True(stale.Length == 0, "Rules for fields that no longer exist: " + string.Join(", ", stale));
    }

    [Fact]
    public void EveryTargetFieldHasAnExplicitRule()
    {
        string[] uncovered = ExecutionReportComparer.PublicPropertiesOf<SkillRunTargetInfo>()
            .Select(property => property.Name)
            .Where(name => !ExecutionReportComparer.TargetRules.ContainsKey(name))
            .ToArray();

        Assert.True(uncovered.Length == 0,
            "SkillRunTargetInfo fields with no comparison rule: " + string.Join(", ", uncovered));
    }

    /// <summary>豁免必须写出理由。没有理由的豁免与"忘了比"无从区分。</summary>
    [Fact]
    public void EveryExemptionCarriesAReason()
    {
        var silent = ExecutionReportComparer.ReportRules
            .Concat(ExecutionReportComparer.TargetRules)
            .Where(rule => rule.Value.Treatment is FieldTreatment.Exempt or FieldTreatment.Shape)
            .Where(rule => string.IsNullOrWhiteSpace(rule.Value.Reason))
            .Select(rule => rule.Key)
            .ToArray();

        Assert.True(silent.Length == 0, "Exempt/Shape fields with no written reason: " + string.Join(", ", silent));
    }

    /// <summary>task 1.5:自己比自己必须绿。做不到这一条,每次重放都是假警报。</summary>
    [Fact]
    public void AReportIsEquivalentToItself()
    {
        ExecutionReport report = Sample();
        Assert.Empty(ExecutionReportComparer.Compare(report, report));
    }

    /// <summary>豁免字段变了不该报差异 —— 否则重放永远不可能绿。</summary>
    [Fact]
    public void ExemptFieldsDoNotRaiseDifferences()
    {
        ExecutionReport expected = Sample();
        ExecutionReport actual = Clone(expected);

        actual.RunId = Guid.NewGuid();
        actual.ErrorDetail = "a completely different sentence";
        actual.Timings = new Timings { CompileMs = 9999, RunMs = 1 };
        actual.TargetInfo!.TargetGeneration = expected.TargetInfo!.TargetGeneration + 42;
        actual.Effects!.CreatedIds = new[] { Guid.NewGuid(), Guid.NewGuid() };
        actual.UndoInfo!.RunId = Guid.NewGuid();

        Assert.Empty(ExecutionReportComparer.Compare(expected, actual));
    }

    /// <summary>
    /// **反空转**:每一个被比对的字段,改掉它都必须变红。
    ///
    /// 这是整套自证里唯一难通过的一条 —— 一个 <c>return empty</c> 的比对器能通过其余全部断言。
    /// 逐字段驱动而不是手写几个用例,是为了让"新加的字段忘了接进比对逻辑"也会在这里露馅。
    /// </summary>
    [Theory]
    [InlineData("SchemaVersion")]
    [InlineData("Status")]
    [InlineData("CompileSucceeded")]
    [InlineData("CompilationPhase")]
    [InlineData("ErrorCode")]
    [InlineData("WindowShown")]
    [InlineData("ResultType")]
    [InlineData("ResultText")]
    [InlineData("Summary")]
    [InlineData("ConversationId")]
    [InlineData("CompileDiagnostics")]
    [InlineData("Prints")]
    [InlineData("Warnings")]
    [InlineData("InputRequest")]
    public void MutatingAComparedFieldIsDetected(string field)
    {
        ExecutionReport expected = Sample();
        ExecutionReport actual = Clone(expected);
        Mutate(actual, field);

        IReadOnlyList<ReportDifference> differences = ExecutionReportComparer.Compare(expected, actual);

        Assert.True(differences.Count > 0, $"changing {field} went unnoticed");
        Assert.Contains(differences, difference => difference.Path.StartsWith(field, StringComparison.Ordinal));
    }

    /// <summary>
    /// 提问的**有无**变了必须被检出；而 id / 过期时刻 / 世代变了不该被检出 ——
    /// 那三者每次提问都不同，逐字比只会把每一次重放判成回归。
    /// </summary>
    [Fact]
    public void InputRequestPresenceIsCompared_ButItsVolatileFieldsAreNot()
    {
        ExecutionReport expected = Sample();

        ExecutionReport dropped = Clone(expected);
        dropped.InputRequest = null;
        Assert.Contains(
            ExecutionReportComparer.Compare(expected, dropped),
            difference => difference.Path.StartsWith("InputRequest", StringComparison.Ordinal));

        ExecutionReport rebadged = Clone(expected);
        rebadged.InputRequest = new InputRequest
        {
            InputRequestId = Guid.NewGuid(),
            ExpiresUtc = expected.InputRequest!.ExpiresUtc.AddHours(7),
            TargetGeneration = expected.InputRequest.TargetGeneration + 99,
            Questions = new[] { new InputQuestion { Key = "layer", Prompt = "totally different wording" } },
        };
        Assert.DoesNotContain(
            ExecutionReportComparer.Compare(expected, rebadged),
            difference => difference.Path.StartsWith("InputRequest", StringComparison.Ordinal));
    }

    /// <summary>
    /// 复杂类型走文本比对 = 比两个类型名,而它们永远相等。
    /// 不在这里炸掉,给报告加一个复杂字段再随手标成 <c>Verbatim</c>,该字段上的回归就永远不会被发现 ——
    /// 而完整性守卫仍然是绿的,因为那个字段**有**规则,只是那条规则什么也没在比。
    /// </summary>
    [Fact]
    public void ComplexTypesCannotSneakThroughTextComparison()
    {
        var boom = Assert.Throws<InvalidOperationException>(
            () => ExecutionReportComparer.RejectUncomparable("Whatever", new EffectSet()));
        Assert.Contains("EffectSet", boom.Message, StringComparison.Ordinal);

        // 值就是其文本表示的类型照常通过。
        ExecutionReportComparer.RejectUncomparable("Ok", "text");
        ExecutionReportComparer.RejectUncomparable("Ok", ExecutionStatus.Failed);
        ExecutionReportComparer.RejectUncomparable("Ok", 42);
        ExecutionReportComparer.RejectUncomparable("Ok", Guid.NewGuid());
        ExecutionReportComparer.RejectUncomparable("Ok", null);
    }

    /// <summary>
    /// Payload 的叶子值也要比。只比键的结构会让 <c>count: 3</c> 与 <c>count: 0</c> 判成等价,
    /// 而「这次操作做了几个对象」恰恰是 operation 最该被盯住的输出。
    /// </summary>
    [Fact]
    public void PayloadScalarChangesAreDetected()
    {
        ExecutionReport expected = Sample();

        ExecutionReport differentCount = Clone(expected);
        differentCount.Payload = JObject.Parse(@"{""id"":""a1b2c3d4-0000-0000-0000-000000000002"",""count"":0}");
        Assert.Contains(ExecutionReportComparer.Compare(expected, differentCount),
            difference => difference.Path == "Payload.count");

        // 但换一个新生成的 id 不该误报 —— 它每次运行本来就不同。
        ExecutionReport freshId = Clone(expected);
        freshId.Payload = JObject.Parse(@"{""id"":""" + Guid.NewGuid() + @""",""count"":3}");
        Assert.Empty(ExecutionReportComparer.Compare(expected, freshId));
    }

    [Fact]
    public void MutatingNestedShapeIsDetected()
    {
        ExecutionReport expected = Sample();

        ExecutionReport fewerObjects = Clone(expected);
        fewerObjects.Effects!.CreatedCount = 1;
        Assert.Contains(ExecutionReportComparer.Compare(expected, fewerObjects),
            difference => difference.Path == "Effects.CreatedCount");

        ExecutionReport renamedDocument = Clone(expected);
        renamedDocument.TargetInfo!.DocumentName = "other.3dm";
        Assert.Contains(ExecutionReportComparer.Compare(expected, renamedDocument),
            difference => difference.Path == "TargetInfo.DocumentName");

        // ComponentName/DisplayTag 改成规范化后仍逐字比对 —— 抹的只是实例前缀,
        // 落到别的组件上必须照样变红。
        ExecutionReport otherComponent = Clone(expected);
        otherComponent.TargetInfo!.ComponentName = "SomeOtherComponent";
        Assert.Contains(ExecutionReportComparer.Compare(expected, otherComponent),
            difference => difference.Path == "TargetInfo.ComponentName");

        ExecutionReport lostTarget = Clone(expected);
        lostTarget.TargetInfo!.InstanceId = Guid.Empty;
        Assert.Contains(ExecutionReportComparer.Compare(expected, lostTarget),
            difference => difference.Path == "TargetInfo.InstanceId.HasValue");

        ExecutionReport missingHandle = Clone(expected);
        missingHandle.TargetHandle = "";
        Assert.Contains(ExecutionReportComparer.Compare(expected, missingHandle),
            difference => difference.Path == "TargetHandle.Shape");

        ExecutionReport rhinoHandle = Clone(expected);
        rhinoHandle.TargetHandle = TargetHandle.Create(
            TargetKind.Rhino,
            Guid.NewGuid(), Guid.NewGuid(), Guid.Empty, ControlSessionId.New()).Format();
        Assert.Contains(ExecutionReportComparer.Compare(expected, rhinoHandle),
            difference => difference.Path == "TargetHandle.Shape");

        ExecutionReport differentPayload = Clone(expected);
        differentPayload.Payload = JObject.Parse("""{"id":"x","other":3}""");
        Assert.Contains(ExecutionReportComparer.Compare(expected, differentPayload),
            difference => difference.Path.StartsWith("Payload", StringComparison.Ordinal));
    }

    /// <summary>规范化抹的是**已知会变的**三类,剩下的每个字符都还得相等。</summary>
    [Fact]
    public void NormalizationErasesOnlyRunSpecificNoise()
    {
        string windows = ExecutionReportComparer.Normalize(
            @"[CS1002] Line 3: ; expected (from: C:\Temp\CompileCaches\a1b2c3d4-0000-0000-0000-000000000001.cs)");
        string posix = ExecutionReportComparer.Normalize(
            "[CS1002] Line 3: ; expected (from: /tmp/CompileCaches/99999999-0000-0000-0000-000000000009.cs)");

        Assert.Equal(windows, posix);
        // 机器可读的那两段原样保留;措辞被换成占位符(见下面 CompilerProseIsLocaleNoise 的理由)。
        Assert.Contains("[CS1002] Line 3: ", windows, StringComparison.Ordinal);

        // 抹掉噪音不等于抹掉内容:错误号变了仍然必须不同。
        Assert.NotEqual(windows, ExecutionReportComparer.Normalize(
            @"[CS1003] Line 3: ; expected (from: C:\Temp\a1b2c3d4-0000-0000-0000-000000000001.cs)"));
    }

    /// <summary>
    /// 编译诊断的措辞由 Roslyn 按进程界面语言产生 —— 中文环境 `应输入 ;`、英文环境 `; expected`,
    /// 同一段坏代码、同一个编译器(真机实测)。它不是 AiMo 的契约面;旧 CLI 与 Router 当年调的是同一个编译器,
    /// 所以文案差异永远只说明"跑测试的人 locale 不同"。
    /// 但**错误号与行号是**契约面:它们变了必须变红,否则这条规范化就成了一张免死金牌。
    /// </summary>
    [Fact]
    public void CompilerProseIsLocaleNoiseButTheCodeAndLineAreNot()
    {
        string chinese = ExecutionReportComparer.Normalize("[CS1002] Line 19: 应输入 ;");
        string english = ExecutionReportComparer.Normalize("[CS1002] Line 19: ; expected");
        Assert.Equal(chinese, english);

        // 行号变了 —— 红。
        Assert.NotEqual(chinese, ExecutionReportComparer.Normalize("[CS1002] Line 20: 应输入 ;"));

        // 错误号变了 —— 红。
        Assert.NotEqual(chinese, ExecutionReportComparer.Normalize("[CS1003] Line 19: 应输入 ;"));

        // 带路径尾巴的形态同样成立,且尾巴不会被措辞规则吃掉。
        Assert.Equal(
            ExecutionReportComparer.Normalize(@"[CS1002] Line 19: 应输入 ; (from: C:\Temp\a.cs)"),
            ExecutionReportComparer.Normalize("[CS1002] Line 19: ; expected (from: /tmp/b.cs)"));

        // 不是编译诊断的文本一个字都不动。
        Assert.Equal("just a sentence", ExecutionReportComparer.Normalize("just a sentence"));
    }

    /// <summary>
    /// AiMoGH 昵称前缀 `[F4]` 是 InstanceId 的首字节,而 InstanceId 本身只比有无。
    /// 抹掉它是为了不从后门把那条规则又比一遍;但这个"抹"必须窄到不碰别的东西 ——
    /// 尤其不能碰诊断里同样是方括号的 `[CS1002]`,那是这一层最该保住的内容。
    /// </summary>
    [Fact]
    public void AiMoGhNicknamePrefixIsNoiseButTheNameIsNot()
    {
        // 同一个组件名、不同的实例前缀 —— 等价。
        Assert.Equal(
            ExecutionReportComparer.Normalize("[F4] AiMoGH"),
            ExecutionReportComparer.Normalize("[6D] AiMoGH"));

        // 名字本身变了仍然必须不同。
        Assert.NotEqual(
            ExecutionReportComparer.Normalize("[F4] AiMoGH"),
            ExecutionReportComparer.Normalize("[F4] SomethingElse"));

        // 只锚在串首:诊断的错误号原样保留。
        Assert.Contains("[CS1002]", ExecutionReportComparer.Normalize("[CS1002] Line 3: ; expected"),
            StringComparison.Ordinal);

        // 句中的方括号也不动。
        Assert.Contains("[AB]", ExecutionReportComparer.Normalize("target is [AB] AiMoGH"),
            StringComparison.Ordinal);
    }

    /// <summary>
    /// undo 标签是 <c>"AiMo Skill Run " + RunId</c>,而 RunId 是豁免字段。
    /// 只有 runId 不同必须绿,措辞不同必须红 —— 否则这条比对要么是假警报,要么什么都没比。
    /// </summary>
    [Fact]
    public void UndoLabelIgnoresTheRunIdButNotTheWording()
    {
        ExecutionReport expected = Sample();

        ExecutionReport differentRunId = Clone(expected);
        differentRunId.UndoInfo!.Label = "AiMo Skill Run " + Guid.NewGuid();
        expected.UndoInfo!.Label = "AiMo Skill Run " + Guid.NewGuid();
        Assert.DoesNotContain(ExecutionReportComparer.Compare(expected, differentRunId),
            difference => difference.Path == "UndoInfo.Label");

        ExecutionReport differentWording = Clone(expected);
        differentWording.UndoInfo!.Label = "Something Else " + Guid.NewGuid();
        Assert.Contains(ExecutionReportComparer.Compare(expected, differentWording),
            difference => difference.Path == "UndoInfo.Label");
    }

    [Fact]
    public void BaselineRoundTripsThroughTheWireJsonRules()
    {
        var baseline = new RouterGoldenBaseline
        {
            RecordedCommit = "e1c04ce",
            HostVersion = "8.19.25000",
            RecordedAtUtc = new DateTimeOffset(2026, 7, 27, 0, 0, 0, TimeSpan.Zero),
            Samples = new[]
            {
                new RouterGoldenSample
                {
                    Name = "rhino-code-success",
                    Lane = "rhino-code",
                    ExpectSuccess = false,
                    Request = Support.Requests.Code(),
                    Report = Sample(),
                },
            },
        };

        RouterGoldenBaseline back = ControlJson.Deserialize<RouterGoldenBaseline>(baseline.Serialize())!;

        Assert.Equal(baseline.RecordedCommit, back.RecordedCommit);
        Assert.Equal(baseline.HostVersion, back.HostVersion);
        Assert.Single(back.Samples);
        Assert.Empty(ExecutionReportComparer.Compare(baseline.Samples[0].Report!, back.Samples[0].Report!));
    }

    /// <summary>
    /// 基线的形状校验。**跨平台跑**:它只读文件、不碰宿主 ——
    /// 与 <c>RouterReproducesEveryGoldenSample</c> 不同,后者要驱动真机,故标 <c>[WindowsFact]</c>。
    /// 缺文件立即判红,不静默跳过;那正是 7.1 修掉的那种失效方式。
    /// </summary>
    [Fact]
    public void RecordedBaselineIsWellFormed()
    {
        string path = RouterGoldenBaseline.PathUnder(RepoRoot);
        Assert.True(File.Exists(path),
            $"v3 黄金输出基线不存在: {path}。请先按 task 7.5 录制基线,再摘掉此用例的 Skip。");

        RouterGoldenBaseline baseline = RouterGoldenBaseline.Load(path);

        Assert.False(string.IsNullOrWhiteSpace(baseline.RecordedCommit), "baseline does not record which commit it came from");
        Assert.False(string.IsNullOrWhiteSpace(baseline.HostVersion), "baseline does not record the host version");

        // 五条 lane、成功与失败各一 —— task 1.1/1.2 要求的覆盖面,由这里而不是由记忆来保证。
        string[] lanes = baseline.Samples.Select(sample => sample.Lane).Distinct().OrderBy(x => x).ToArray();
        Assert.Equal(
            new[] { "composer-apply", "composer-scaffold", "gh-code", "operation", "rhino-code" }, lanes);

        foreach (string lane in lanes)
        {
            RouterGoldenSample[] inLane = baseline.Samples.Where(sample => sample.Lane == lane).ToArray();
            Assert.Contains(inLane, sample => sample.ExpectSuccess);
            Assert.Contains(inLane, sample => !sample.ExpectSuccess);
        }

        // composer lane 的失败码在 ComposerOutput.errorCode 里,不在 Report 里 ——
        // 只读 Report 会把 composer 的失败样本当成"没有码",于是四个必需码的检查形同虚设。
        string[] failureCodes = baseline.Samples
            .Where(sample => !sample.ExpectSuccess)
            .Select(sample => sample.Report?.ErrorCode
                ?? (string?)sample.ComposerOutput?["errorCode"]
                ?? "")
            .ToArray();
        // **`RequestExpired` 不在这个清单里,那是有意的(task 11.19),别"顺手补回来"。**
        // 过期请求在**帧解析层**就被拒(`RouterControlPipeProtocol.ValidateDeadline` → Error 帧),
        // `ExecuteAsync` 一次都没跑,于是根本**没有 `ExecutionReport` 可录**;
        // 而 `RouterGoldenSample` 只有 Report / ComposerOutput 两个槽,装不下一个 Error 帧。
        // 要它就得给黄金模型加第三个槽并给比较器配规则 —— 那是为一件**别处已经证明了的事**
        // 往一个形状干净的模型里塞特例:两层都各有单元测试盯着
        // (`RouterProtocolTests.OversizedParameters_AreRejected` 同族的帧层用例断言了那个码,
        //  `RouterExecutionServiceTests.ExpiredRequest_IsRejectedBeforeAnythingHappens` 断言了进程内那条)。
        // 换成 `OperationNotFound`:它同样是一条**经管道可达**的失败码,录制器已经在录
        // (`record-router-baseline.py` 的 `no_such_operation` 样本),覆盖面这件事因此没有损失。
        foreach (string required in new[]
                 {
                     SkillErrorCodes.CompileFailed, SkillErrorCodes.TargetChanged,
                     SkillErrorCodes.TargetAiMoGHBusy, SkillErrorCodes.OperationNotFound,
                 })
        {
            Assert.Contains(required, failureCodes);
        }

        // 每条样本自己比自己必须绿 —— 基线本身若不自洽,拿它当基准就毫无意义。
        foreach (RouterGoldenSample sample in baseline.Samples)
        {
            if (sample.IsComposerLane)
            {
                Assert.True(sample.ComposerOutput != null,
                    $"Composer sample '{sample.Name}' carries no output. composer 的结果不是 ExecutionReport,"
                    + " 必须存进 ComposerOutput;存成 Report 只会得到 null 或残片。");
                continue;
            }

            Assert.True(sample.Report != null,
                $"Sample '{sample.Name}' has no report. `TargetChanged` 与 `TargetAiMoGHBusy` 两条挑不动的失败路径"
                + " 需要手工录制并粘进来(录制器会把步骤打到 stderr);占位样本入仓即视为基线不完整。");
            Assert.Empty(ExecutionReportComparer.Compare(sample.Report!, sample.Report!));

            // 不可重放的样本必须说明它依赖什么环境前提。这条守卫放在这里而不是只放在重放门里,
            // 是因为重放门要真机才跑,而"某条样本悄悄不再被验证"应当在每一次构建上就被发现。
            Assert.True(sample.IsReplayable || !string.IsNullOrWhiteSpace(sample.AmbientPrecondition),
                $"Sample '{sample.Name}' cannot be replayed and gives no reason. "
                + "无声地不被验证的样本,与忘了验证无从区分。");
        }
    }

    static ExecutionReport Clone(ExecutionReport report) =>
        ControlJson.Deserialize<ExecutionReport>(ControlJson.Serialize(report))!;

    static void Mutate(ExecutionReport report, string field)
    {
        PropertyInfo property = typeof(ExecutionReport).GetProperty(field)!;
        object? current = property.GetValue(report);

        object? mutated = current switch
        {
            string text => text + "-changed",
            bool flag => !flag,
            string[] lines => lines.Length == 0 ? new[] { "added" } : lines.Select(line => line + "!").ToArray(),
            ExecutionStatus.Failed => ExecutionStatus.Cancelled,
            // 只换问的是哪件事 —— id / 过期时刻 / 世代都按规则豁免，改它们本就不该被检出。
            InputRequest asked => new InputRequest
            {
                InputRequestId = asked.InputRequestId,
                ExpiresUtc = asked.ExpiresUtc,
                TargetGeneration = asked.TargetGeneration,
                Questions = new[] { new InputQuestion { Key = "material", Prompt = "Which material?" } },
            },
            CompilationPhase phase => phase == CompilationPhase.Failed ? CompilationPhase.None : CompilationPhase.Failed,
            _ => throw new InvalidOperationException($"No mutation defined for {field} ({current?.GetType().Name})."),
        };

        // ErrorCode 不能置空:非成功终态的不变量要求它非空,置空会让断言测到构造器而不是比对器。
        property.SetValue(report, mutated);
    }
}
