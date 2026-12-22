// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Transport;
using AiMo.TestSupport;

namespace AiMo.Router.Tests.Golden;

/// <summary>一条黄金样本:一个请求,以及录制时保存的终态报告。</summary>
public sealed class RouterGoldenSample
{
    /// <summary>人读的名字,用来在失败信息里指认是哪一条。</summary>
    public string Name { get; set; } = "";

    /// <summary><c>rhino-code</c> / <c>gh-code</c> / <c>operation</c> / <c>composer-scaffold</c> / <c>composer-apply</c>。</summary>
    public string Lane { get; set; } = "";

    /// <summary>期望这条样本走成功路径还是失败路径 —— 录成功却重放出失败,光看差异列表是看不出的。</summary>
    public bool ExpectSuccess { get; set; }

    public SkillRunRequest? Request { get; set; }

    /// <summary>skill lane 的终态报告。composer lane 为 null —— 见 <see cref="ComposerOutput"/>。</summary>
    public ExecutionReport? Report { get; set; }

    /// <summary>
    /// composer lane 的输出。
    ///
    /// 当年录制的 composer CLI 结果**不是** <see cref="ExecutionReport"/>:它是
    /// <c>{ok, displayLabel, outputPath, code, report, wireApplyReport, target}</c>,
    /// 其中 <c>report</c> 还只是一份精简摘要。硬塞进 <see cref="Report"/> 会得到 null 或残片,
    /// 而残片会让比对器"绿"得毫无意义。原样存下来,用 JSON 结构去比。
    /// </summary>
    public Newtonsoft.Json.Linq.JObject? ComposerOutput { get; set; }

    /// <summary>
    /// 非空 = 这条样本的报告**不是请求的函数**,而取决于录制当时的环境状态;重放同一个请求
    /// 不可能重现它,重放门据此跳过,理由写在这里。
    ///
    /// 目前有两条,都是真机实测确认的:
    /// <list type="bullet">
    /// <item><c>TargetAiMoGHBusy</c> —— 要另一个 run 正持有同一目标的租约;</item>
    /// <item><c>TargetChanged</c> —— 要客户端**不**原样回传 CreateSession 解析出的目标。
    /// 旧 CLI 与 Router 当年都原样回传,所以两者结构上都产不出这个码;它是宿主对「乱报目标的客户端」的守卫,
    /// 录制它用的是一个故意不回传的第二跳客户端。
    /// **task 4.20 之后 Router 自己也会发这个码**(resume 回来的活体元数据与 handle 不符),
    /// 但那是**另一条**路径:它是请求的函数(handle 与宿主回报之差),可重放,不属于本字段管的环境态。</item>
    /// </list>
    ///
    /// 空 = 可重放,重放门**必须**真的调用一次 Router。跳过而不写理由与"忘了比"无从区分,
    /// 所以守卫要求:非 composer 且不可重放的样本,这里必须有话说。
    /// </summary>
    public string AmbientPrecondition { get; set; } = "";

    public bool IsComposerLane => Lane.StartsWith("composer", StringComparison.Ordinal);

    /// <summary>能否经「把 Request 再发一次」重现。composer 的输出不是 ExecutionReport,同样不走重放门。</summary>
    public bool IsReplayable =>
        !IsComposerLane
        && string.IsNullOrWhiteSpace(AmbientPrecondition)
        && Request != null
        && Report != null;
}

/// <summary>
/// 黄金样本基线(块 A 1.3)。
///
/// <see cref="RecordedCommit"/> 与 <see cref="HostVersion"/> **必须**记下来:
/// 一份不知道录自哪个版本的基线,在它与实现分歧时无法判断该改哪一边 ——
/// 于是它最终总是被改成"和现在一样",而那正好抹掉了它存在的意义。
/// </summary>
public sealed class RouterGoldenBaseline
{
    public const string CurrentSchemaVersion = "aimo.router-golden/v3";

    /// <summary>
    /// 基线文件的位置。
    ///
    /// **偏离 task 1.3 的字面路径**(它写的是 <c>AiMo.Compile.Tests/TestData/</c>):
    /// 那条任务写在 <c>AiMo.Router.Tests</c> 存在之前。基线**只**被 Router 的黄金输出回归测试消费,
    /// 放在另一个工程里会让它的归属与生命周期都看不出来。
    /// 录制器与它同目录,写出来的文件就落在读它的地方。
    /// </summary>
    public const string RelativePath = "RouterTests/TestData/router-golden-v3.json";

    public string SchemaVersion { get; set; } = CurrentSchemaVersion;

    /// <summary>录制时的仓库 commit。</summary>
    public string RecordedCommit { get; set; } = "";

    /// <summary>录制时宿主自报的版本。</summary>
    public string HostVersion { get; set; } = "";

    public DateTimeOffset RecordedAtUtc { get; set; }

    public RouterGoldenSample[] Samples { get; set; } = Array.Empty<RouterGoldenSample>();

    public static string PathUnder(string repoRoot) =>
        AiMo.TestSupport.RepoLayout.Resolve(RelativePath);

    /// <summary>
    /// 读基线。**用与线上完全相同的 <see cref="ControlJson"/> 规则** ——
    /// 基线里的报告就是当年从线上收下来的那一份,换一套宽松的反序列化去读它,
    /// 比对的就不再是同一个东西了。
    /// </summary>
    public static RouterGoldenBaseline Load(string path)
    {
        string json = System.IO.File.ReadAllText(path);
        RouterGoldenBaseline baseline = ControlJson.Deserialize<RouterGoldenBaseline>(json)
            ?? throw new InvalidDataException($"Baseline is empty: {path}");

        if (baseline.SchemaVersion != CurrentSchemaVersion)
        {
            throw new InvalidDataException(
                $"Baseline schema is '{baseline.SchemaVersion}', expected '{CurrentSchemaVersion}'.");
        }
        return baseline;
    }

    public string Serialize() => ControlJson.Serialize(this);
}
