// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Operations;
using AiMo.Common.Targeting;
using AiMo.Router.Core.Sequence;

namespace AiMo.Router.Tests.Support;

/// <summary>测试用的合法请求。默认走 Rhino 代码 lane —— 它是唯一会经过完整编译路径的那条。</summary>
public static class Requests
{
    /// <summary>
    /// 解析器要的是一份完整的脚本文档,不是一行语句 —— 它据此判断这段代码属于哪条 lane。
    /// 用真实形状的样本,否则测试会在「碰宿主之前就 CompileFailed」处早退,
    /// 而那正好绕过了本该被测的整条编排序列。
    /// </summary>
    public const string TrivialCode = """
using AiMoCore;

public class Script_Instance : CSharpScriptInstance
{
    public override ScriptReturnValue Main()
    {
        Print("router test");
        return true;
    }
}
""";

    /// <summary>本套测试共用的宿主实例。固定值,好让"换了实例身份"在断言里一眼可见。</summary>
    public static readonly Guid HostInstance = new("11111111-1111-1111-1111-111111111111");

    /// <summary>
    /// 本套测试共用的 agent 身份。**非空是必需的**:Router 在建会话之前就拒绝空 `AgentId`
    /// (`RequestShapePolicy.HasSessionIdentity`),因为没有 agent 身份的会话绑不了、
    /// 它的 handle 也永远 resume 不了。夹具不填的话每条测试都会在校验处早退,
    /// 而那正好绕过了本该被测的编排序列。
    /// </summary>
    public const string Agent = "router-tests-agent";

    public static SkillRunRequest Code(
        Guid? runId = null, string code = TrivialCode, int deadlineSeconds = 60, Guid? hostInstanceId = null) =>
        new()
        {
            RunId = runId ?? Guid.NewGuid(),
            HostInstanceId = hostInstanceId ?? HostInstance,
            Kind = ExecutionKind.CSharpCode,
            FullCode = code,
            AgentId = Agent,
            Target = new SkillRunTargetSelector { Kind = TargetKind.Rhino },
            DeadlineUtc = DateTimeOffset.UtcNow.AddSeconds(deadlineSeconds),
        };

    /// <summary>
    /// 操作名**没有默认值**,每个调用点必须自己写出来。
    ///
    /// 这里曾默认 <c>rhino_get_document_info</c> —— 一个注册面里根本不存在的名字(真机 `OperationNotFound`)。
    /// 假名字之所以能活这么久,是因为 <see cref="FakeHostTransport"/> 无条件成功、从不查目录:
    /// <c>OperationLane_DoesNotCompile</c> 于是在断言一件运行期不可能发生的事。
    /// 有默认值就必然有"没人看过这个名字"的调用点,所以只能不给。
    /// 名字的真伪由 <c>RouterGuardTests.EveryOperationNameInTheTests_IsActuallyRegistered</c> 盯着。
    /// </summary>
    /// <summary>夹具发出的操作版本。**精确匹配**:注册在别的版本上等于没注册,回的是 `OperationVersionUnsupported`。</summary>
    public const string OperationVersion = "1.0.0";

    /// <summary>
    /// The version the fixture sends for <paramref name="name"/>: <see cref="OperationVersion"/>, except for operations
    /// whose parameter surface changed since (host-integration 9.1 bumped <c>gh_scan_gh_folder</c> to 1.1.0 when
    /// <c>Recursive</c> became optional). Exact, like every operation version.
    /// </summary>
    public static string VersionOf(string name) => name == "gh_scan_gh_folder" ? "1.1.0" : OperationVersion;

    public static SkillRunRequest Operation(string name, Guid? runId = null) =>
        new()
        {
            RunId = runId ?? Guid.NewGuid(),
            HostInstanceId = HostInstance,
            Kind = ExecutionKind.Operation,
            OperationName = name,
            OperationVersion = Requests.OperationVersion,
            Parameters = new Newtonsoft.Json.Linq.JObject(),
            AgentId = Agent,
            Target = new SkillRunTargetSelector { Kind = TargetKind.Rhino },
            DeadlineUtc = DateTimeOffset.UtcNow.AddSeconds(60),
        };

    /// <summary>
    /// 无目标请求:`Host` 层级、不带宿主 id、不带句柄 —— router 进程内那条离线 lane 的规范形态。
    ///
    /// 单独开一个入口而不是给 <see cref="Operation"/> 加参数,是因为这两种请求的**寻址语义相反**:
    /// 一个必须指名宿主,一个必须不指。混在一个工厂里,调用点就得靠读默认值才知道自己发的是哪种。
    ///
    /// 名字照样按位置传普通字符串字面量 —— <c>RouterGuardTests</c> 连这个入口一起扫,
    /// 于是离线算子的名字与版本同样受「必须真的注册过」那条守卫约束。
    /// </summary>
    public static SkillRunRequest Offline(
        string name, Newtonsoft.Json.Linq.JObject? parameters = null, Guid? runId = null) =>
        new()
        {
            RunId = runId ?? Guid.NewGuid(),
            Kind = ExecutionKind.Operation,
            Scope = TargetScope.Host,
            OperationName = name,
            OperationVersion = VersionOf(name),
            Parameters = parameters ?? new Newtonsoft.Json.Linq.JObject(),
            AgentId = Agent,
            Target = new SkillRunTargetSelector { Kind = TargetKind.Rhino },
            DeadlineUtc = DateTimeOffset.UtcNow.AddSeconds(60),
        };

    /// <summary>
    /// **故意没有注册过**的操作名。测 <c>OperationNotFound</c> 需要这样一个名字,
    /// 而在测试里就地拼一个字面量会绕过名字守卫 —— 所以由夹具持有它,并在这里说明白它为什么假。
    ///
    /// 取名要一眼看得出是假的:真出现在某份注册面里,那就是注册面写错了,不是这里该改。
    /// </summary>
    public const string NeverRegisteredName = "aimo_no_such_operation";

    /// <summary>用一个**故意没注册**的名字发无目标请求。测 <c>OperationNotFound</c> 用。</summary>
    public static SkillRunRequest UnregisteredOffline() => Offline(NeverRegisteredName);

    /// <summary>
    /// 用一个故意没注册的名字发**带宿主 id** 的请求。
    /// 用来钉住反面性质:未知名字带着宿主地址仍归宿主,router 不截胡 ——
    /// 否则日后插件新增 <c>Host</c> 层级算子会被这条 lane 吞掉。
    /// </summary>
    public static SkillRunRequest UnregisteredAddressed()
    {
        SkillRunRequest request = Offline(NeverRegisteredName);
        request.HostInstanceId = HostInstance;
        return request;
    }

    /// <summary>
    /// 按目录里真实存在的一条描述符发请求。名字取自**活体目录**而不是字面量,
    /// 于是「发现出来的每一条都真的能分派」这件事不必手写清单也能断言。
    /// </summary>
    public static SkillRunRequest OfflineFor(OperationDescriptor descriptor)
    {
        SkillRunRequest request = Offline(descriptor.Name);
        request.OperationVersion = descriptor.Version;
        return request;
    }

    // —— 序列的步骤夹具 ——
    //
    // 与单发请求同一条规矩:`OperationName` 只在这里被赋值。
    // `RouterGuardTests.OperationRequests_AreBuiltOnlyByTheFixture` 盯着这一点,
    // 而 `EveryOperationNameInTheTests_IsActuallyRegistered` 保证写进来的名字**真的注册过** ——
    // 两条合起来才挡得住「测试里用一个注册面根本不存在的名字，而假宿主无条件成功」。

    /// <summary>一步 typed 算子。名字必须是真注册过的。</summary>
    public static SequenceStep OperationStep(string name, string version = "1.0.0") => new()
    {
        Kind = ExecutionKind.Operation,
        OperationName = name,
        OperationVersion = version,
        Parameters = new Newtonsoft.Json.Linq.JObject(),
    };

    /// <summary>一步代码 lane。</summary>
    public static SequenceStep CodeStep(
        ExecutionKind kind = ExecutionKind.CSharpCode, string code = TrivialCode) => new()
    {
        Kind = kind,
        FullCode = code,
    };

    /// <summary>
    /// 故意写歪的步骤 —— 校验必须在**碰文档之前**拒掉它们。
    /// 放在夹具里而不是各测试内联,理由与上面同:`OperationName` 的赋值点只此一处。
    /// </summary>
    public static SequenceStep MalformedStep(string shape) => shape switch
    {
        "operation without version" => new SequenceStep
        {
            Kind = ExecutionKind.Operation,
            OperationName = "get_objects",
        },
        "operation carrying code" => new SequenceStep
        {
            Kind = ExecutionKind.Operation,
            OperationName = "get_objects",
            OperationVersion = "1.0.0",
            FullCode = TrivialCode,
        },
        "code without code" => new SequenceStep { Kind = ExecutionKind.CSharpCode },
        "code naming an operation" => new SequenceStep
        {
            Kind = ExecutionKind.CSharpCode,
            OperationName = "get_objects",
            FullCode = TrivialCode,
        },
        _ => throw new ArgumentOutOfRangeException(nameof(shape), shape, "Unknown malformed shape."),
    };
}
