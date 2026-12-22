// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Diagnostics;
using System.Reflection.Metadata;
using System.Reflection.PortableExecutable;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using AiMo.Common.Execution;
using AiMo.Common.Router;
using AiMo.Common.Targeting;
using AiMo.Common.Transport;
using AiMo.Router.NamedPipes;
using Newtonsoft.Json.Linq;
using AiMo.TestSupport;

namespace AiMo.Router.Tests;

/// <summary>
/// 结构性守卫(task 4.9 / 6.4 / 7.2 / 7.8 / 7.11)。
///
/// 这些断言挡的都是**将来某次改动**,而不是当下的某个 bug:
/// 核心一旦引用了管道类型,「加 MCP 只写一个适配器」就不再成立,而那件事要到写 MCP 时才会发现。
/// </summary>
public class RouterGuardTests
{
    static readonly string RepoRoot = RepoLayout.Root;

    static XDocument LoadProject(RepoProject project) =>
        LoadProject(RepoLayout.RelativeProjectFile(project));

    static XDocument LoadProject(string relativePath)
    {
        string path = RepoLayout.Resolve(relativePath);
        Assert.True(File.Exists(path), $"Project not found: {relativePath}");
        return XDocument.Load(path);
    }

    static string[] IncludesOf(XDocument project, string itemName) =>
        project.Descendants(itemName).Select(x => (string?)x.Attribute("Include") ?? "").ToArray();

    /// <summary>
    /// 读**编译产物的 TypeRef 表**,而不是 grep 源码。
    ///
    /// 源码扫描认不出别名、扩展方法与泛型实参里藏着的引用;IL 里的 TypeRef 是编译器实际记下的
    /// 「本程序集用到了哪些外部类型」,那才是这条铁律的真正判据。
    /// </summary>
    static IReadOnlyCollection<string> TypeReferencesOf(string assemblyPath)
    {
        using var stream = File.OpenRead(assemblyPath);
        using var reader = new PEReader(stream);
        MetadataReader metadata = reader.GetMetadataReader();

        var names = new HashSet<string>(StringComparer.Ordinal);
        foreach (TypeReferenceHandle handle in metadata.TypeReferences)
        {
            TypeReference reference = metadata.GetTypeReference(handle);
            string ns = metadata.GetString(reference.Namespace);
            string name = metadata.GetString(reference.Name);
            names.Add(ns.Length == 0 ? name : ns + "." + name);
        }
        return names;
    }

    /// <summary>
    /// task 4.9:核心不得引用任何传输类型。
    ///
    /// <c>ControlTarget</c> 是**允许**的 —— 它是寻址用的枚举(「这次要找 Rhino 还是 GH」),
    /// 与管道无关;<c>IHostTransport</c> 的签名本来就带着它。
    /// </summary>
    [Fact]
    public void RouterCore_DoesNotReferenceTransport()
    {
        string core = Path.Combine(AppContext.BaseDirectory, $"{RepoLayout.AssemblyName(RepoProject.RouterCore)}.dll");
        Assert.True(File.Exists(core), $"Core assembly not next to the tests: {core}");

        string[] forbidden =
        {
            "PipeFraming", "ControlPipeProtocol", "ControlPipeNames", "ControlPipeClient", "ExecutionPipeClient",
            "ControlRequestFrame", "ControlResponseFrame",
            "RouterControlPipeProtocol", "RouterRequestFrame", "RouterResponseFrame",
            "RouterExecuteRequest", "RouterComposeRequest", "RouterRunSnapshot", "RouterStatus",
        };

        IReadOnlyCollection<string> references = TypeReferencesOf(core);

        string[] offenders = references
            .Where(reference =>
                reference.StartsWith("System.IO.Pipes", StringComparison.Ordinal)
                || forbidden.Any(bad => reference.EndsWith("." + bad, StringComparison.Ordinal) || reference == bad))
            .ToArray();

        Assert.True(offenders.Length == 0,
            "AiMo.Router.Core references transport types: " + string.Join(", ", offenders));
    }

    /// <summary>
    /// Router 执行路径**永不读** <c>Local.RunningInChinese</c>(design §4)。
    ///
    /// 单参数的 <c>Local.Get(key)</c> 也算读它 —— 它内部就是拿那个全局标志去查表。
    /// 这三个文件是编译路径上全部会产出诊断的地方;它们一旦回落到全局标志,
    /// 英文请求就会拿到中文错误消息,而对 agent 来说错误消息是全部可读信息。
    /// </summary>
    [Theory]
    [InlineData("Runtime/CodeScripts/Analysis/SyntaxConverter.cs")]
    [InlineData("Runtime/GHAiMo/GH_SyntaxAnalyzer.cs")]
    [InlineData("Runtime/Compiler/RhinoScriptsCompiler.cs")]
    public void CompilePathDiagnostics_TakeTheLanguageFromTheCall(string relativePath)
    {
        string source = File.ReadAllText(RepoLayout.Resolve(relativePath));
        string code = Regex.Replace(Regex.Replace(source, @"/\*.*?\*/", "", RegexOptions.Singleline), @"//[^\r\n]*", "");

        Assert.DoesNotContain("Local.RunningInChinese", code, StringComparison.Ordinal);

        // 单参数重载 = 读全局。带语言实参的那个才是每调用的。
        MatchCollection bare = Regex.Matches(code, @"Local\.Get\(\s*""[^""]*""\s*\)");
        Assert.True(bare.Count == 0,
            $"{relativePath} still resolves text from the process-wide language: "
                + string.Join(", ", bare.Select(match => match.Value)));
    }

    /// <summary>核心的工程引用同样不得含第一跳适配器 —— 传递引用会把上面那条守卫绕过去。</summary>
    [Fact]
    public void RouterCore_HasNoProjectEdgeToTheTransportAdapter()
    {
        string[] references = IncludesOf(LoadProject(RepoProject.RouterCore), "ProjectReference");

        Assert.DoesNotContain(references, x => x.Contains(RepoLayout.ProjectName(RepoProject.RouterNamedPipes), StringComparison.OrdinalIgnoreCase));

        // 帧翻译层同样在核心之外。Dispatch 依赖 RouterRequestFrame 等帧类型,
        // 一旦核心引用它,上面那条 TypeRef 守卫就会被**传递引用**从背后绕过去。
        Assert.DoesNotContain(references, x => x.Contains(RepoLayout.ProjectName(RepoProject.RouterDispatch), StringComparison.OrdinalIgnoreCase));

        Assert.Contains(references, x => x.Contains(RepoLayout.ProjectName(RepoProject.Contracts), StringComparison.OrdinalIgnoreCase));
        Assert.Contains(references, x => x.Contains(RepoLayout.ProjectName(RepoProject.Runtime), StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>
    /// 第一跳承载必须**经由** <c>AiMo.Router.Dispatch</c> 拿帧翻译,而不是自己留一份。
    ///
    /// 本条原先还挡「两种承载互不引用」—— 远程承载(<c>AiMo.Router.Remote</c>)已随 broker 链路退役
    /// 整体删除,那半条断言没有对象了,留着即永真。日后若再建第二种承载,连同断言一起加回来。
    /// </summary>
    [Fact]
    public void FirstHopBinding_TakesFrameTranslationFromDispatch()
    {
        string[] fromPipes = IncludesOf(
            LoadProject(RepoProject.RouterNamedPipes), "ProjectReference");
        Assert.Contains(fromPipes, x => x.Contains(RepoLayout.ProjectName(RepoProject.RouterDispatch), StringComparison.OrdinalIgnoreCase));
    }

    /// <summary>
    /// 帧翻译层只能有**一份**。它先前住在命名管道工程里,第二种承载若照抄一份,
    /// 两份会各自演化 —— 那是最难查的一类缺陷,所以在这里钉死。
    /// </summary>
    [Fact]
    public void FrameTranslation_HasExactlyOneImplementation()
    {
        string[] hits = RepoLayout.RepositorySources("RouterRequestDispatcher.cs").ToArray();

        Assert.True(hits.Length == 1,
            "RouterRequestDispatcher must exist exactly once, found: " + string.Join(", ", hits));
        Assert.Contains(RepoLayout.ProjectName(RepoProject.RouterDispatch), hits[0], StringComparison.Ordinal);
    }

    /// <summary>
    /// 请求预算只能有**一份**实现,两种传输绑定共用。
    ///
    /// 这条不是预防性的,是补一个已经发生过的漂移:命名管道那份加了 <c>DrainMargin</c>、
    /// 远程链路那份没加,且过期兜底一边给 5 秒另一边给 1 毫秒。于是同一个 near-deadline 请求
    /// 在两条承载上结果不同 —— 而 wire-spec 只描述了一种行为,P7(传输无关性)会红在产品侧。
    ///
    /// 判据钉在**提取截止时间的那个 switch** 上:它是"自己又算了一遍"的特征。
    /// </summary>
    [Fact]
    public void RequestBudget_HasExactlyOneImplementation()
    {
        const string marker = "DeadlineUtc ?? default";

        var offenders = new List<string>();
        foreach (string project in new[] { RepoLayout.DirectoryName(RepoProject.RouterNamedPipes), RepoLayout.DirectoryName(RepoProject.RouterDispatch) })
        {
            string root = Path.Combine(RepoRoot, project);
            if (!Directory.Exists(root)) continue;

            foreach (string path in Directory.EnumerateFiles(root, "*.cs", SearchOption.AllDirectories))
            {
                if (path.Contains($"{Path.DirectorySeparatorChar}obj{Path.DirectorySeparatorChar}")
                    || path.Contains($"{Path.DirectorySeparatorChar}bin{Path.DirectorySeparatorChar}")) continue;
                if (File.ReadAllText(path).Contains(marker, StringComparison.Ordinal))
                {
                    offenders.Add(Path.GetRelativePath(RepoRoot, path));
                }
            }
        }

        Assert.True(offenders.Count == 0,
            "Transport bindings must call RouterControlPipeProtocol.BudgetFor instead of computing the "
            + "deadline budget themselves; two copies that must stay equal will drift. Offenders: "
            + string.Join(", ", offenders));
    }

    /// <summary>
    /// task 6.4:router 管道**不得**用普通构造器创建。
    /// 普通构造器给的是"当前用户 + LocalSystem + 管理员"的宽松默认 ACL,
    /// 而这条管道承载的是任意编译代码的执行请求。
    /// </summary>
    [Fact]
    public void RouterPipe_HasExplicitAcl()
    {
        string source = File.ReadAllText(
            RepoLayout.PathOf(RepoProject.RouterNamedPipes, "RouterPipeServer.cs"));

        Assert.DoesNotContain("new NamedPipeServerStream(", source, StringComparison.Ordinal);
        Assert.Contains("CurrentUserPipeSecurity.Create", source, StringComparison.Ordinal);
    }

    /// <summary>SID 取不到就启动失败 —— 在最可疑的环境里放宽最关键的一道门是最坏的选择。</summary>
    [Fact]
    public void RouterPipeSecurity_FailsClosedWithoutASid()
    {
        string source = File.ReadAllText(
            RepoLayout.PathOf(RepoProject.Contracts, "Transport", "CurrentUserPipeSecurity.cs"));

        Assert.Matches(@"SecurityIdentifier\s+user\s*=\s*identity\.User\s*\?\?\s*throw new InvalidOperationException", source);
        Assert.Contains("security.SetOwner(user)", source, StringComparison.Ordinal);
        Assert.Contains("security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false)", source, StringComparison.Ordinal);
        Assert.Single(Regex.Matches(source, @"\bsecurity\.AddAccessRule\s*\(").Cast<Match>());
        Assert.Contains("PipeAccessRights.FullControl", source, StringComparison.Ordinal);
        Assert.DoesNotContain("WellKnownSidType.WorldSid", source, StringComparison.Ordinal);
        Assert.DoesNotContain("BuiltinAdministrators", source, StringComparison.Ordinal);
    }

    /// <summary>task 7.2:组合根注册了回收器却没启动,等于没有回收 —— 断言的是**启动**。</summary>
    [Fact]
    public async Task Router_RegistersAndStartsArtifactReclaimer()
    {
        await using var host = new AiMo.Router.RouterHost(new Support.FakeHostTransport());

        Assert.False(host.Reclaimer.IsRunning);
        host.StartCore();
        Assert.True(host.Reclaimer.IsRunning);
        Assert.True(host.Router.Lifecycle.AcceptsRequests);
    }

    /// <summary>
    /// task 10.1:**插件侧零改动**。
    ///
    /// 这是整次改动的核心承诺:第二跳协议与两个插件一个字都不动,于是 router 上线不需要
    /// 用户同步升级 Rhino/GH 里的插件。真机上已经实证过一次(带新契约的 router 对着用旧契约
    /// 编译的插件跑通全部 18 项),但那是一次性的观察 —— 这条守卫让它**持续**成立。
    ///
    /// 判据取依赖方向:插件不得引用 router 的任何一层。它们一旦引用了,
    /// "零改动"就不再可能,而那件事会在某次看似无关的重构里悄悄发生。
    /// </summary>
    [Theory]
    [InlineData("Rhino/AiMo.Rhino.csproj")]
    [InlineData("Grasshopper/AiMo.Grasshopper.csproj")]
    public void ExecutionPlugins_DoNotReferenceTheRouter(string projectPath)
    {
        XDocument project = LoadProject(projectPath);
        string[] edges = IncludesOf(project, "ProjectReference")
            .Concat(IncludesOf(project, "Compile"))
            .Concat(IncludesOf(project, "Reference"))
            .ToArray();

        foreach (string edge in edges)
        {
            Assert.False(edge.Contains(RepoLayout.ProjectName(RepoProject.Router), StringComparison.OrdinalIgnoreCase),
                $"{projectPath} pulls in the router: {edge}");
        }
    }

    /// <summary>task 7.11:编辑器依赖图不得混入 Router 入口与第一跳传输。</summary>
    [Fact]
    public void WpfEditor_DoesNotReferenceRouter()
    {
        string[] references = IncludesOf(LoadProject(RepoProject.Editor), "ProjectReference")
            .Concat(IncludesOf(LoadProject(RepoProject.Editor), "Compile"))
            .ToArray();

        foreach (string reference in references)
        {
            Assert.False(reference.Contains(RepoLayout.ProjectName(RepoProject.Router), StringComparison.OrdinalIgnoreCase),
                $"WPF editor pulls in the router: {reference}");
        }
    }

    /// <summary>
    /// task 7.8:wire spec 与 router 实际接受的帧一致。
    /// 一份没人对账的规范会安静地漂移成说明性小说,而客户端是照着它写的。
    /// </summary>
    [Fact]
    public void WireSpec_MatchesWhatTheRouterActuallyAccepts()
    {
        JObject spec = JObject.Parse(AiMo.Router.Program.WireSpec());

        Assert.Equal(RouterControlPipeProtocol.Version, (int)spec["version"]!);

        Assert.Equal(
            RouterControlPipeProtocol.KnownVerbs.OrderBy(x => x, StringComparer.Ordinal),
            spec["verbs"]!.Select(x => (string)x!).OrderBy(x => x, StringComparer.Ordinal));
        Assert.Equal(
            RouterControlPipeProtocol.HostOnlyVerbs.OrderBy(x => x, StringComparer.Ordinal),
            spec["hostOnlyVerbs"]!.Select(x => (string)x!).OrderBy(x => x, StringComparer.Ordinal));
        Assert.Equal(ControlPipeProtocol.StatusUnauthorizedClient, (string)spec["hostOnlyVerbRejectionCode"]!);
        Assert.Equal(ControlPipeProtocol.StatusUnknownRequest, (string)spec["unknownVerbRejectionCode"]!);

        Assert.Equal(PipeFraming.MaxFrameBytes, (int)spec["framing"]!["maxFrameBytes"]!);
        Assert.Equal(4, (int)spec["framing"]!["lengthPrefixBytes"]!);
        Assert.Equal("little", (string)spec["framing"]!["lengthEndianness"]!);

        // `agentIdRequired` 不是一个装饰性的布尔:直接拿运行时策略去证它。
        // 只写进 JSON 而不对着实现断言,它就会在实现改掉的那天悄悄变成谎话。
        Assert.True((bool)spec["limits"]!["agentIdRequired"]!);
        Assert.False(RequestShapePolicy.HasSessionIdentity("", out _));
        Assert.True(RequestShapePolicy.HasSessionIdentity("any-agent", out _));

        Assert.Equal(RouterControlPipeProtocol.MaxPayloadBytes, (int)spec["limits"]!["maxPayloadBytes"]!);
        Assert.Equal(
            (int)RouterControlPipeProtocol.MaxDeadlineHorizon.TotalSeconds,
            (int)spec["limits"]!["maxDeadlineHorizonSeconds"]!);

        Assert.Equal(RouterPipeServer.WaitingSlots, (int)spec["concurrency"]!["waitingListenerSlots"]!);
        Assert.Equal(RouterPipeServer.MaxConcurrentDispatch, (int)spec["concurrency"]!["maxConcurrentDispatch"]!);
        Assert.False((bool)spec["concurrency"]!["queuesOverflow"]!);
        Assert.Equal(SkillErrorCodes.RouterBusy, (string)spec["concurrency"]!["overflowCode"]!);
        Assert.Equal(
            ControlListenerPool.DefaultMaxConsecutiveStartupFailures,
            (int)spec["concurrency"]!["maxConsecutiveStartupFailures"]!);
        Assert.Equal(
            ControlListenerPool.DefaultRetryDelayMilliseconds,
            (int)spec["concurrency"]!["startupRetryDelayMilliseconds"]!);

        Assert.Equal(RouterPipeServer.MaxServerInstances, (int)spec["transport"]!["maxServerInstances"]!);
        Assert.Equal(
            AiMo.Router.Core.Runs.RouterRunRegistry.DefaultMaxActiveRuns, (int)spec["runs"]!["maxActiveRuns"]!);
        Assert.Equal(
            AiMo.Router.Core.Runs.RouterRunRegistry.DefaultTerminalCapacity, (int)spec["runs"]!["terminalCapacity"]!);
        Assert.Equal(
            (int)AiMo.Router.Core.Runs.RouterRunRegistry.DefaultTerminalRetention.TotalSeconds,
            (int)spec["runs"]!["terminalRetentionSeconds"]!);
        Assert.False((bool)spec["runs"]!["clientDisconnectCancelsRun"]!);

        Assert.Equal(
            (int)RouterPipeServer.FirstFrameTimeout.TotalSeconds, (int)spec["timeouts"]!["firstFrameSeconds"]!);
        Assert.Equal(
            (int)RouterControlPipeProtocol.DrainMargin.TotalSeconds,
            (int)spec["timeouts"]!["drainMarginSeconds"]!);
        Assert.Equal(
            AiMo.Compile.Connect.ControlPipeClient.ConnectTimeoutMilliseconds,
            (int)spec["timeouts"]!["secondHopConnectMilliseconds"]!);
        Assert.Equal(
            AiMo.Compile.Connect.ControlPipeClient.ExchangeTimeoutMilliseconds,
            (int)spec["timeouts"]!["secondHopExchangeMilliseconds"]!);
        Assert.Equal(
            (int)AiMo.Router.Core.RouterTimeouts.DefaultDrainAfterCancel.TotalSeconds,
            (int)spec["timeouts"]!["drainAfterCancelSeconds"]!);
        Assert.Equal(
            (int)AiMo.Router.Core.RouterTimeouts.DefaultSecondHopCancel.TotalSeconds,
            (int)spec["timeouts"]!["secondHopCancelSeconds"]!);
    }

    /// <summary>
    /// 规范里写的响应字段名,必须**逐字**就是服务端真正发出去的那些。
    ///
    /// 这条守卫来自一次真机失败:规范把字段写成小写(`v` / `kind`),而服务端发的是
    /// `V` / `Kind` —— 客户端照着规范写,于是每个字段都读成空。
    /// 规范之所以能这样错着放在那里,正是因为**没有任何东西拿它和实际字节对过账**。
    /// </summary>
    [Fact]
    public void WireSpec_ResponseFieldNamesMatchWhatTheServerEmits()
    {
        var frame = new RouterResponseFrame
        {
            V = RouterControlPipeProtocol.Version,
            Kind = RouterResponseKind.Status,
            Router = new RouterStatus(),
            Run = new RouterRunSnapshot(),
            Execution = ExecutionReport.Succeeded(Guid.NewGuid()),
            Composer = new RouterComposerResult(),
        };

        string[] emitted = JObject.Parse(RouterControlPipeProtocol.Serialize(frame))
            .Properties().Select(property => property.Name)
            .OrderBy(name => name, StringComparer.Ordinal)
            .ToArray();

        JObject spec = JObject.Parse(AiMo.Router.Program.WireSpec());
        string[] documented = spec["json"]!["fieldNameCasing"]!["responseFields"]!
            .Select(x => (string)x!)
            .OrderBy(name => name, StringComparer.Ordinal)
            .ToArray();

        Assert.Equal(emitted, documented);
        Assert.Equal("PascalCase", (string)spec["json"]!["fieldNameCasing"]!["responses"]!);
    }

    /// <summary>
    /// 规范里的错误码集必须与运行时声明的**完全一致**——两个方向都验。
    ///
    /// 只验"列的都存在"是不够的:SKILL.md 已经把手写码表删掉并指向这份规范作为唯一真源,
    /// 于是**漏列**比多列更致命 —— agent 会对着一个不完整的清单去处理它永远认不出来的失败,
    /// 而清单本身仍然读起来像穷尽的。这正是当初那张手写表的失效方式,不能换个文件重演一遍。
    ///
    /// 例外只有两类,逐条具名:
    /// - <c>Ready</c> / <c>Status</c>:不是错误码,是控制管道的响应种类;
    /// - <c>InvalidComponentGuid</c> / <c>ComponentCreationFailed</c> / <c>SessionAllocationFailed</c>:
    ///   宿主建会话内部的码,只出现在第二跳,客户端在第一跳上永远看不到。
    /// </summary>
    [Fact]
    public void WireSpec_ListsExactlyTheRealErrorCodes()
    {
        string[] secondHopOnly =
        {
            "Ready",
            "InvalidComponentGuid", "ComponentCreationFailed", "SessionAllocationFailed",
        };

        // `ControlPipeProtocol` 里只有 `Status*` 是码;`*Verb` 是动词,`StatusKind`/`ErrorKind` 是响应种类。
        // 不按名字筛就会把动词也当成码,而那种"缺失"是假的。
        var declared = new HashSet<string>(
            typeof(SkillErrorCodes).GetFields()
                .Where(field => field.IsLiteral && field.FieldType == typeof(string))
                .Concat(typeof(ControlPipeProtocol).GetFields()
                    .Where(field => field.IsLiteral && field.FieldType == typeof(string)
                                    && field.Name.StartsWith("Status", StringComparison.Ordinal)
                                    && !field.Name.EndsWith("Verb", StringComparison.Ordinal)
                                    && field.Name != "StatusKind"))
                .Select(field => (string)field.GetRawConstantValue()!)
                .Where(code => !secondHopOnly.Contains(code, StringComparer.Ordinal)),
            StringComparer.Ordinal);

        JObject spec = JObject.Parse(AiMo.Router.Program.WireSpec());
        var listed = new HashSet<string>(spec["errorCodes"]!.Select(x => (string)x!), StringComparer.Ordinal);

        string[] invented = listed.Except(declared, StringComparer.Ordinal).OrderBy(x => x).ToArray();
        string[] missing = declared.Except(listed, StringComparer.Ordinal).OrderBy(x => x).ToArray();

        Assert.True(invented.Length == 0, "wire spec lists codes that do not exist: " + string.Join(", ", invented));
        Assert.True(missing.Length == 0,
            "wire spec omits codes an agent will actually hit: " + string.Join(", ", missing));
    }

    /// <summary>router 管道名必须仍从单一来源派生,不得在 spec 或代码里另写一份模板。</summary>
    [Fact]
    public void WireSpec_PipeNameTemplateMatchesTheSingleSource()
    {
        JObject spec = JObject.Parse(AiMo.Router.Program.WireSpec());
        string template = (string)spec["transport"]!["pipeNameTemplate"]!;

        string user = "someone";
        string expected = ControlPipeNames.Router(user);
        string rendered = template.Replace("{userScope}", ControlPipeNames.ComputeUserScope(user));

        Assert.Equal(expected, rendered);
    }

    /// <summary>参考客户端必须真的在仓里,且用的是同一套动词与分帧 —— 不是一段示意伪代码。</summary>
    [Fact]
    public void ReferenceClient_ExistsAndSpeaksTheSameProtocol()
    {
        string path = Path.Combine(RepoRoot, "skills", "aimo", "scripts", "aimo_router_client.py");
        Assert.True(File.Exists(path), $"Reference client is missing: {path}");

        string source = File.ReadAllText(path);
        foreach (string verb in RouterControlPipeProtocol.KnownVerbs)
        {
            Assert.Contains($"\"{verb}\"", source, StringComparison.Ordinal);
        }
        Assert.Contains("AimoPipe_Router_", source, StringComparison.Ordinal);
        Assert.Matches(new Regex(@"struct\.pack\(\s*""<I""", RegexOptions.None), source);
    }

    /// <summary>
    /// 跨账号寻址:客户端算出的第一跳管道名,必须与 C# 侧对**同一个账号名**算出的逐字相同。
    ///
    /// 这条守卫钉的是**行为**,不是措辞。作用域算法号称「单一来源」,可它在两种语言里各写了一遍 ——
    /// Python 必须能在没被告知端点的情况下自己找到 router,所以它复算了整个 MD5。
    /// 两份实现随时可能漂移,而漂移的表现是「连不上,且不知道为什么」:名字算错与权限不足
    /// 在客户端看来只差一个 errno。
    ///
    /// 三条路径一起钉:函数、构造器、命令行。只钉其中一条,另外两条就能悄悄走偏。
    /// </summary>
    [Fact]
    public void ReferenceClient_DerivesTheSamePipeNameAsTheHost()
    {
        // 一个全小写 ASCII 名字证不了什么:大小写归一化与编码差异恰恰是两份实现最容易分头走的地方。
        foreach (string account in new[] { "some-other-account", "Some-Other-Account", "冯瀚", "a.b-c_d" })
        {
            AssertSamePipeName(account);
        }
    }

    static void AssertSamePipeName(string account)
    {
        string expected = @"\\.\pipe\" + ControlPipeNames.Router(account);

        string output = RunPython($@"
import contextlib, io, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(sys.argv[1])))
import aimo_router_client as rc

print(rc.pipe_path(""{account}""))
print(rc.RouterClient(""{account}"").path)

# 命令行那条也要走真的解析,不然 flag 接错了参数照样静默。
buffer = io.StringIO()
with contextlib.redirect_stdout(buffer):
    rc.main([""--pipe-user"", ""{account}"", ""pipe-name""])
print(buffer.getvalue().strip())
");

        string[] derived = output.Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(line => line.Trim())
            .ToArray();

        Assert.Equal(3, derived.Length);
        Assert.All(derived, line => Assert.Equal(expected, line));
    }

    /// <summary>
    /// 「没这个管道」与「有但不让你进」必须回不同的码。
    ///
    /// 两者要采取的动作正好相反:前者是名字算错了(多半该给 <c>--pipe-user</c>),
    /// 后者是名字对了、身份不够(得换成那个账号去跑,那个参数帮不上忙)。
    /// 塌成同一个码,就是把人送去改错的东西 —— 我在 windows-test-host 上正是靠这两个 errno 的差别
    /// 才判出「作用域已经对了,剩下的是 ACL」。
    /// </summary>
    [Theory]
    [InlineData("PermissionError", "ControlPipeAccessDenied")]
    [InlineData("FileNotFoundError", "ControlPipeUnavailable")]
    public void ReferenceClient_TellsAccessDeniedApartFromNoSuchPipe(string raised, string expectedCode)
    {
        string output = RunPython($@"
import builtins, io, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(sys.argv[1])))
import aimo_router_client as rc

def refuse(*a, **kw):
    raise {raised}(13 if ""{raised}"" == ""PermissionError"" else 2, ""synthetic"")

builtins.open = refuse
errors = io.StringIO()
with __import__('contextlib').redirect_stderr(errors):
    rc.main([""status""])
print(json.loads(errors.getvalue())[""errorCode""])
");
        Assert.Equal(expectedCode, output.Trim());
    }

    /// <summary>
    /// 显式给了 <c>--pipe-user</c> 却是空的,必须被拒,不得静默退回"当前账号"。
    ///
    /// 两侧的空值语义本来就不一样:C# 是 <c>userName ?? "default"</c>(只挡 null),
    /// Python 是 <c>user_name or getpass.getuser()</c>(空串也回落)。
    /// 于是 <c>--pipe-user ""</c> 会让调用方点了名、却连去自己那里 —— 而且一声不吭。
    /// 这类"静默连错对象"比连不上坏得多:连不上会重试,连错了会照常执行。
    /// </summary>
    [Fact]
    public void ReferenceClient_RefusesAnEmptyPipeUserInsteadOfFallingBack()
    {
        string output = RunPython(@"
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(sys.argv[1])))
import aimo_router_client as rc
print(rc.main([""--pipe-user"", ""   "", ""pipe-name""]))
");
        Assert.Equal("2", output.Trim());
    }

    /// <summary>
    /// `--pipe-user` 的帮助里,「它不授予任何权限」必须落在**开头两句之内**。
    ///
    /// 位置是有意义的:一个扫一眼 `--help` 的 agent 只会读到开头。把免责声明放在末尾,
    /// 等于把最要紧的那句留给最不可能被读到的位置 —— 而误读的后果是它以为这个参数
    /// 能访问别人的 router,然后把连不上归因到错的地方。
    ///
    /// 判的是**顺序**,不是原话:改写措辞不该判红,把它挪到后面才该判红。
    /// </summary>
    [Fact]
    public void ReferenceClient_PipeUserHelpLeadsWithTheNoAuthorityClaim()
    {
        // 断言**渲染后**的 help,不是源码。扫源码挡不住这种情形:两句话写在注释或别的字符串里,
        // 守卫看着是绿的,而 `--help` 实际打出来的没有它们 —— agent 读到的是后者。
        string help = RunPython(@"
import argparse, io, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(sys.argv[1])))
import aimo_router_client as rc

buffer = io.StringIO()
try:
    with __import__('contextlib').redirect_stdout(buffer):
        rc.main([""--help""])
except SystemExit:
    pass
rendered = buffer.getvalue()
# 只认**选项块**里那一行(行首两个空格),不要 usage 行里的 `[--pipe-user PIPE_USER]` ——
# 后者先出现,按子串找必然抓错。
match = re.search(r""^\s{2}--pipe-user\b"", rendered, re.M)
if match is None:
    raise SystemExit(""--pipe-user has no entry in the options block"")
tail = rendered[match.start():]
# 下一个选项同样从新的一行、两个空格加短横开始。
end = re.search(r""\n\s{2}-"", tail)
print(re.sub(r""\s+"", "" "", tail[:end.start() if end else len(tail)]).strip())
").Trim();

        Assert.False(string.IsNullOrWhiteSpace(help), "--pipe-user has no help text at all.");

        Assert.Contains("SELECTS WHICH ROUTER", help, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("GRANTS NOTHING", help, StringComparison.OrdinalIgnoreCase);

        // 判「它落在第几句」。前两句之内算前置;掉到后面就等于没写给扫一眼的人看。
        // 先把缩写里的点摘掉,否则 `e.g.` 会凭空多切出两句,把本来就在开头的那句判成第四句。
        string prose = Regex.Replace(help, @"\b(e\.g|i\.e|etc)\.", "$1");
        string[] sentences = Regex.Split(prose, @"(?<=[.!?])\s+")
            .Where(sentence => sentence.Trim().Length > 0).ToArray();
        int claim = Array.FindIndex(sentences,
            sentence => sentence.Contains("GRANTS NOTHING", StringComparison.OrdinalIgnoreCase));

        Assert.True(claim >= 0 && claim <= 1,
            $"The no-authority claim sits in sentence {claim + 1} of the --pipe-user help. "
            + "An agent skimming --help reads the opening and stops; put it back at the front.");
    }

    /// <summary>
    /// 参考客户端读应答帧**不得**按大小写敏感的方式取字段。
    ///
    /// 这条守卫来自一次真机失败:服务端用 Newtonsoft 默认命名,成员名逐字上线(`V`/`Kind`/`Execution`),
    /// 而客户端读的是 `v`/`kind`/`execution` —— 九处全中,每个响应都长得像 `v=None`。
    ///
    /// 它藏得住是因为**方向不对称**:Newtonsoft 绑定传入的 JSON 大小写不敏感,所以客户端"发"一直正常,
    /// 只有"读"才炸。进程内的往返测试永远碰不到它 —— 两端各用各的类型,
    /// 从来没有一个真实的 Python 进程去读 C# 序列化出来的字节。
    /// </summary>
    [Fact]
    public void ReferenceClient_ReadsResponseFieldsCaseInsensitively()
    {
        string source = File.ReadAllText(
            Path.Combine(RepoRoot, "skills", "aimo", "scripts", "aimo_router_client.py"));

        // **不按变量名匹配** —— 那样把 `response` 改名成 `res` 就能让守卫静默通过,
        // 而缺陷原封不动。改为盯住那个动作本身:`.get("…")` 是 Python 里读字典的
        // 大小写敏感写法,客户端里一次都不该出现,读一律走 field()。
        // 单双引号都要挡 —— 只写 `\"` 的话,改成 `.get('success')` 就绕过去了。
        string[] getters = Regex.Matches(source, @"\.get\(\s*[""']")
            .Select(match => match.Value)
            .ToArray();
        Assert.True(getters.Length == 0,
            $"reference client reads a field case-sensitively ({getters.Length} × `.get(…)`); use field(payload, name)");
        Assert.Contains("def field(", source, StringComparison.Ordinal);

        // 字符串下标读只允许出现在 field() 自己的实现里。**不点名具体字段** ——
        // 逐个列 `["v"]` / `["kind"]` 只挡住列到的那几个,而下一个字段照样能溜过去。
        int fieldBody = source.IndexOf("def field(", StringComparison.Ordinal);
        int afterField = source.IndexOf("\nclass ", fieldBody, StringComparison.Ordinal);
        string outsideField = source[..fieldBody] + source[afterField..];

        // **不留按名字的豁免** —— 那正是上一版守卫失效的方式。客户端里一律走 field(),
        // 连读自己刚构造的请求字典也不例外:多一处例外,就多一条将来能溜过去的缝。
        // argparse 的 choices=[...] 是列表字面量,不是下标,不会被这个模式命中。
        string[] subscripts = Regex.Matches(outsideField, @"\w\s*\[\s*[""'][A-Za-z]")
            .Select(match => match.Value.Trim())
            .ToArray();
        Assert.True(subscripts.Length == 0,
            "reference client subscripts a payload with a literal key outside field(): " + string.Join(", ", subscripts));
    }

    /// <summary>
    /// 参考客户端**真的跑一次**,构造出的请求必须能被服务端的 DTO 原样吃下(task 6.2)。
    ///
    /// 读源码的守卫挡不住这一类:字段名拼错(<c>targetRef</c> 写成 <c>target_ref</c>)在两端都不会报错 ——
    /// Newtonsoft 静默忽略不认识的键,于是 handle 根本没上线,而调用方看到的是一次"成功建了新会话"。
    /// 这里让 Python 真的构造一遍,再用服务端的类型反序列化,拼错就是 default 值,当场判死。
    /// </summary>
    [Fact]
    public void ReferenceClient_BuildsRequestsTheServerDeserialisesIntact()
    {
        const string handle = "aimo:gh/h=8f3c1a2b/d=91ce77a0/t=5b7f2c31/s=4d2e0b19";
        var document = Guid.NewGuid();
        var component = Guid.NewGuid();
        var host = Guid.NewGuid();

        string script =
            "import importlib.util,json,sys\n" +
            "s=importlib.util.spec_from_file_location('rc',sys.argv[1])\n" +
            "m=importlib.util.module_from_spec(s); s.loader.exec_module(m)\n" +
            $"print(json.dumps(m.operation_run('gh_get_canvas_state','2.0.0','{host}'," +
            $"{{'page':1}},'Grasshopper',120,'{document}','{component}','{handle}'," +
            "'GhComponent','agent-7','conv-9',42)))\n";

        string json = RunPython(script);
        SkillRunRequest? request = ControlJson.Deserialize<SkillRunRequest>(json);

        Assert.NotNull(request);
        Assert.Equal(ControlSchema.SkillRunV2, request!.SchemaVersion);
        Assert.Equal(ExecutionKind.Operation, request.Kind);
        Assert.Equal(host, request.HostInstanceId);
        Assert.Equal(handle, request.TargetRef);
        Assert.Equal("gh_get_canvas_state", request.OperationName);
        Assert.Equal("2.0.0", request.OperationVersion);
        Assert.NotNull(request.Parameters);
        Assert.Equal(TargetScope.GhComponent, request.Scope);
        Assert.Equal(TargetKind.Grasshopper, request.Target.Kind);
        Assert.Equal(document, request.Target.DocumentId);
        Assert.Equal(component, request.Target.InstanceId);
        // 没有 AgentId 宿主就不写绑定,于是回来的 handle **永远 resume 不了** —— 它必须真的上线。
        Assert.Equal("agent-7", request.AgentId);
        Assert.Equal("conv-9", request.ConversationId);
        Assert.Equal(42, request.ExpectedGeneration);
        Assert.NotEqual(default, request.DeadlineUtc);
        Assert.NotEqual(Guid.Empty, request.RunId);
    }

    /// <summary>
    /// 两条 lane 的默认 scope 不是同一个,而错一个就是一次 `OperationTargetMismatch`:
    /// 代码 lane 的 GH 目标**必须**是组件(脚本得装在组件上才能解算),
    /// 而 GH 的 typed operation 多数作用于**画布**。
    /// </summary>
    [Fact]
    public void ReferenceClient_DefaultsGrasshopperScopePerLane()
    {
        string script =
            "import importlib.util,json,sys\n" +
            "s=importlib.util.spec_from_file_location('rc',sys.argv[1])\n" +
            "m=importlib.util.module_from_spec(s); s.loader.exec_module(m)\n" +
            "print(json.dumps({'code':m.code_run('x','11111111-1111-1111-1111-111111111111'," +
            "'Grasshopper')['scope'],'op':m.operation_run('o','1.0.0'," +
            "'11111111-1111-1111-1111-111111111111',None,'Grasshopper')['scope']}))\n";

        JObject scopes = JObject.Parse(RunPython(script));

        Assert.Equal(nameof(TargetScope.GhComponent), (string?)scopes["code"]);
        Assert.Equal(nameof(TargetScope.GhDocument), (string?)scopes["op"]);
    }

    /// <summary>
    /// 只带 handle、不带实例 id 的请求也必须能被反序列化(task 6.2)。
    ///
    /// 这条单独立着,是因为它曾经真的坏过:客户端把空实例 id 发成 <c>""</c>,而服务端那头是 <c>Guid</c> ——
    /// **反序列化阶段就炸**,调用方拿到的是一个解析错误,而不是"handle 的 h= 段已经指明了实例"这条正路。
    /// 带实例 id 的那条用例照不到它:那时字段是合法 GUID。
    /// </summary>
    [Fact]
    public void ReferenceClient_ResumeOnlyRequest_OmitsTheInstanceIdRatherThanSendingEmpty()
    {
        const string handle = "aimo:rhino/h=8f3c1a2b/d=91ce77a0/t=-/s=4d2e0b19";
        string script =
            "import importlib.util,json,sys\n" +
            "s=importlib.util.spec_from_file_location('rc',sys.argv[1])\n" +
            "m=importlib.util.module_from_spec(s); s.loader.exec_module(m)\n" +
            $"print(json.dumps(m.code_run('x',target_ref='{handle}')))\n";

        string json = RunPython(script);
        Assert.DoesNotContain("\"hostInstanceId\": \"\"", json, StringComparison.Ordinal);

        SkillRunRequest? request = ControlJson.Deserialize<SkillRunRequest>(json);

        Assert.NotNull(request);
        Assert.Equal(Guid.Empty, request!.HostInstanceId);
        Assert.Equal(handle, request.TargetRef);
    }

    /// <summary>
    /// C# 测试提交的每个操作都必须真的注册过,且在夹具发出的那个版本上(task 13.2)。
    ///
    /// 挡的是一整类而不是某一个 bug:<c>FakeHostTransport</c> 无条件成功、从不查目录,
    /// 于是一个**注册面里不存在的名字**在这套测试里可以一直绿着。
    /// <c>rhino_get_document_info</c> 就这样当了七个测试的共享默认值,直到真机回 <c>OperationNotFound</c> ——
    /// 而 <c>OperationLane_DoesNotCompile</c> 那段时间一直在断言一件运行期不可能发生的事。
    ///
    /// **连版本一起比**。名字对、版本不对,回的是 <c>OperationVersionUnsupported</c>,
    /// 只比名字的话这一整类照样在假宿主底下绿着。
    ///
    /// **读不懂的调用点判红,不是跳过。** 这条守卫靠正则认调用点,而正则天生认不全:
    /// 具名实参、常量间接、逐字/内插/原始字符串、字符串拼接 —— 每一种都能让一个名字绕过检查。
    /// 所以这里不去追赶这些写法,而是要求「扫到的调用点数 == 解析出的名字数」:
    /// 任何一种它读不懂的写法都会当场变红并指名文件,而不是悄悄放行。
    /// 代价是夹具的调用点必须写成**按位置传的普通字符串字面量** —— 这个约束本身就是可读性收益。
    ///
    /// **只扫 C# 这一侧**,不扫 <c>Tools/</c> 与 <c>TestData/</c> 下的 Python 驱动 —— 那不是遗漏:
    /// 那些脚本对着真机跑,假名字当场就是一次 <c>OperationNotFound</c>(上面那个就是这么现形的),
    /// 而且录负样本本来就需要一个**故意不存在**的名字(<c>no_such_operation</c>)。
    /// 给它们开按名字的豁免,等于把这条守卫改造成一份可以随手加行的白名单。
    ///
    /// 注册面的读法与 <c>RhinoMcpParityTests</c> 逐字一致(含版本、含顶层枚举):
    /// 两个插件是 net8.0-windows,net8.0 的测试工程引用不了它们,只能扫注册调用点本身。
    /// </summary>
    [Fact]
    public void EveryOperationTheTestsSubmit_IsActuallyRegisteredAtThatVersion()
    {
        IReadOnlyCollection<string> registered = RegisteredOperations();
        Assert.NotEmpty(registered);

        var readable = new List<(string Name, string File)>();
        var unreadable = new List<string>();

        foreach (string path in EnumerateSources(RepoLayout.DirectoryName(RepoProject.RouterTests), "*.cs", SearchOption.AllDirectories))
        {
            string source = File.ReadAllText(path);
            string file = Path.GetFileName(path);

            // 名字后面必须紧跟 `,` 或 `)`:`"a" + b` 之类的拼接读到的只是前半截,
            // 那正是"看着解析成功、实际提交的是别的名字"这条缝。
            MatchCollection parsed = Regex.Matches(source, @"Requests\.(?:Operation|Offline)\(\s*""(?<name>[a-z0-9_]*)""\s*[,)]");
            foreach (Match match in parsed)
            {
                readable.Add((match.Groups["name"].Value, file));
            }

            int calls = Regex.Matches(source, @"Requests\.(?:Operation|Offline)\(").Count;
            if (calls != parsed.Count)
            {
                unreadable.Add($"{file}: {calls - parsed.Count} 处");
            }
        }

        Assert.True(unreadable.Count == 0,
            "this guard cannot read some Requests.Operation call sites; pass the name as a plain positional "
                + "string literal so it stays checkable: " + string.Join(", ", unreadable));

        // 夹具没有默认值了,每个调用点都必须写出名字 —— 所以"一个都没扫到"只可能是模式失配。
        // 不断言这一条的话,一次改名就能让这条守卫变成一句永远成立的空话。
        Assert.NotEmpty(readable);

        string[] fabricated = readable
            .Where(x => !registered.Contains(x.Name + "@" + Support.Requests.VersionOf(x.Name)))
            .Select(x => $"{x.Name}@{Support.Requests.VersionOf(x.Name)} ({x.File})")
            .Distinct(StringComparer.Ordinal)
            .OrderBy(x => x, StringComparer.Ordinal)
            .ToArray();

        Assert.True(fabricated.Length == 0,
            "these operations are submitted by tests but registered nowhere in AiMo.Rhino/AiMo.Grasshopper: "
                + string.Join(", ", fabricated));
    }

    /// <summary>
    /// 操作请求只能从夹具这一个门出去。
    ///
    /// 手搭一个 <c>SkillRunRequest</c> 就绕过了上面那条守卫 —— 名字爱写什么写什么。
    /// 将来真要一个**故意没注册**的名字(比如测 <c>OperationNotFound</c>),
    /// 正确做法是给夹具加一个说明白了的入口,而不是在某个测试里就地拼一个。
    /// </summary>
    [Fact]
    public void OperationRequests_AreBuiltOnlyByTheFixture()
    {
        string[] outsiders = EnumerateSources(RepoLayout.DirectoryName(RepoProject.RouterTests), "*.cs", SearchOption.AllDirectories)
            .Where(path => Path.GetFileName(path) != "Requests.cs")
            .Where(path => Regex.IsMatch(File.ReadAllText(path), @"OperationName\s*="))
            .Select(path => Path.GetFileName(path))
            .OrderBy(x => x, StringComparer.Ordinal)
            .ToArray();

        Assert.True(outsiders.Length == 0,
            "these files set OperationName outside Support/Requests.cs, escaping the name guard: "
                + string.Join(", ", outsiders));
    }

    /// <summary>
    /// 注册调用点本身 —— 运行期目录的来源,回 <c>name@version</c>。
    /// 模式与 <c>RhinoMcpParityTests.EnumerateRegistrations</c> 相同,枚举深度也相同(顶层 <c>*.cs</c>);
    /// 两处但凡有一处更宽,宽的那处就会把另一处不认的名字判成"已注册"。
    /// </summary>
    static IReadOnlyCollection<string> RegisteredOperations()
    {
        var pattern = new Regex(@"Add<[^>]+>\(\s*""(?<name>[a-z0-9_]+)""\s*,\s*""(?<version>[^""]+)""");
        var keys = new HashSet<string>(StringComparer.Ordinal);

        // AiMo.GhArchive 是第三处注册面:那两条离线算子由 router 自己执行,不在任何插件里。
        // 漏掉它,守卫会把 gh_read_gh_file 判成「测试编造的名字」——一条正确的注册反而变成红灯。
        foreach (string directory in new[] { "Rhino/Operations", "Grasshopper/Operations", RepoLayout.DirectoryName(RepoProject.GhArchive) })
        {
            foreach (string path in EnumerateSources(directory, "*.cs", SearchOption.TopDirectoryOnly))
            {
                foreach (Match match in pattern.Matches(File.ReadAllText(path)))
                {
                    keys.Add(match.Groups["name"].Value + "@" + match.Groups["version"].Value);
                }
            }
        }
        return keys;
    }

    /// <summary>
    /// 真机 demo(<c>Tools/e2e-rhino-operation-demo.py</c>)发出的调用序列必须是服务端真吃得下的(task 13.5)。
    ///
    /// demo 只在有 Rhino 的机器上跑得起来,于是它会在**没人跑它的这段时间里**安静地腐烂:
    /// 字段拼错(<c>expectedGeneration</c> 写成 <c>expected_generation</c>)两端都不报错 ——
    /// Newtonsoft 静默忽略不认识的键,于是那次 mutating 调用**根本没带世代**,
    /// 而 demo 看到的是一次"成功"。这里给它注入一个只会返回固定报告的假 client,
    /// 把它**实际发出的每一帧**用服务端自己的 DTO 反序列化一遍,拼错就是 default 值,当场判死。
    ///
    /// **能验的**:字段拼写、DTO 形状、数据在步骤之间的流动(上一步的产出真的进了下一步的请求)。
    /// **验不了的**(必须在真机做,不得拿它冒充):管道连通、注册表里真有这些操作、
    /// Rhino 真的建出了球、视口真的重绘、世代真的递增、handle 真的能恢复会话。
    /// </summary>
    [Fact]
    public void RhinoOperationDemo_BuildsASequenceTheServerDeserialisesIntact()
    {
        var host = Guid.NewGuid();
        var document = Guid.NewGuid();
        var sphere = Guid.NewGuid();
        const string handle = "aimo:rhino/h=8f3c1a2b/d=91ce77a0/t=-/s=4d2e0b19";
        const long generation = 41;

        JObject run = DriveDemo(host, document, sphere, handle, generation, createdCount: 1);

        Assert.True((string?)run["failed"] is null,
            $"demo stopped early: {(string?)run["failed"]}\n{(string?)run["progress"]}");
        var sent = (JArray)run["sent"]!;
        SkillRunRequest[] requests = sent
            .Select(x => ControlJson.Deserialize<SkillRunRequest>(x.ToString())!)
            .ToArray();

        Assert.Equal(
            new[] { "describe_capabilities", "get_document_summary", "create_object",
                    "select_objects", "get_document_summary" },
            requests.Select(x => x.OperationName));

        // 世代取自**上一份报告**。带 0 会被宿主判 TargetGenerationMismatch,
        // 而带错一格正是"对着一份已经变了的文档施加编辑"这件事本身。
        Assert.Equal(generation, requests[2].ExpectedGeneration);
        Assert.Equal(ExecutionKind.Operation, requests[2].Kind);

        // 上一步建出来的那个 id 必须真的流进下一步 —— 断开这条传递,两步各自仍然"成功",
        // 而 demo 演示的"建完就选中它"整个变成了两件互不相干的事。
        Assert.Equal(sphere.ToString(), (string?)requests[3].Parameters?["ids"]?[0]);

        // resume 那次**只带 handle**:h= 段已经指明了实例,再发一个空 GUID 会在反序列化阶段就炸。
        Assert.Equal(handle, requests[4].TargetRef);
        Assert.Equal(Guid.Empty, requests[4].HostInstanceId);
        Assert.False(((JObject)sent[4]).ContainsKey("hostInstanceId"),
            "resume request still carries a hostInstanceId key; it must be omitted, not sent empty");

        // 前四次走实例寻址,一次都不能提前用上 handle —— 否则"handle 能恢复会话"这件事没被演示到。
        Assert.All(requests.Take(4), x => Assert.Equal(host, x.HostInstanceId));
        Assert.All(requests.Take(4), x => Assert.True(string.IsNullOrEmpty(x.TargetRef)));

        // AgentId 全程同一个。绑定的键含它,中途换一个,第 5 步就会落在别人的绑定上或干脆落空。
        Assert.All(requests, x => Assert.Equal(requests[0].AgentId, x.AgentId));
        Assert.False(string.IsNullOrEmpty(requests[0].AgentId));
    }

    /// <summary>
    /// demo 不能被一份自相矛盾的报告糊弄过去(task 13.5)。
    ///
    /// 这条与上面那条是一对:上面证明"顺利时它发得对",这条证明"它真的在看回来的东西"。
    /// 少了这条,一个把所有 <c>require</c> 都删光的 demo 照样能让上面那条全绿。
    /// </summary>
    [Fact]
    public void RhinoOperationDemo_StopsWhenTheReportContradictsItself()
    {
        var host = Guid.NewGuid();

        // 计数说建了两个,id 却只回来一个 —— 真机上这意味着有一个对象没人知道它在哪。
        JObject run = DriveDemo(host, Guid.NewGuid(), Guid.NewGuid(),
            "aimo:rhino/h=8f3c1a2b/d=91ce77a0/t=-/s=4d2e0b19", 41, createdCount: 2);

        Assert.NotNull((string?)run["failed"]);
        // 停在第 3 步,不往下走:后面每一步都建立在那个 id 上,硬跑下去只会报出一串互相掩盖的假失败。
        Assert.Equal(3, ((JArray)run["sent"]!).Count);
    }

    /// <summary>
    /// 用一个只会返回固定报告的假 client 跑一遍 demo,回它实际发出的请求序列。
    ///
    /// 报告按调用次序发放,内容刚好满足 demo 每一步的自证条件 —— <paramref name="createdCount"/>
    /// 是留出来的突变位:把它拧成与 id 个数不符,就该让 demo 停下来。
    /// </summary>
    static JObject DriveDemo(Guid host, Guid document, Guid sphere, string handle, long generation, int createdCount)
    {
        const int objectCount = 12;
        string script = $$"""
            import contextlib, importlib.util, io, json, sys

            spec = importlib.util.spec_from_file_location('demo', sys.argv[1])
            demo = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(demo)

            def report(payload, effects=None, generation={{generation}}):
                return {'success': True, 'status': 'Succeeded', 'errorCode': '', 'errorDetail': '',
                        'targetInfo': {'rhinoDocumentId': '{{document}}', 'targetGeneration': generation},
                        'targetHandle': '{{handle}}',
                        'effects': effects or {}, 'payload': payload}

            catalog = [{'name': n, 'version': '1.0.0'}
                       for n in ('describe_capabilities', 'get_document_summary',
                                 'create_object', 'select_objects')]
            reports = [
                report({'operations': catalog}),
                report({'objectCount': {{objectCount}}}),
                report({}, {'createdCount': {{createdCount}}, 'createdIds': ['{{sphere}}']}, {{generation + 1}}),
                report({'selectedCount': 1}, generation={{generation + 1}}),
                report({'objectCount': {{objectCount + 1}}}, generation={{generation + 1}}),
            ]

            class Fake:
                def __init__(self):
                    self.sent = []

                def execute(self, run):
                    self.sent.append(run)
                    return reports[min(len(self.sent), len(reports)) - 1]

            # demo 的逐步进度是给人看的,走的是 stdout —— 不隔开的话它会把这里的 JSON 顶掉。
            # 但也不能丢:守卫红的时候,那几行就是"它到底卡在哪一步"的唯一线索。
            fake = Fake()
            failed = None
            progress = io.StringIO()
            with contextlib.redirect_stdout(progress):
                try:
                    demo.run_demo(fake, '{{host}}')
                except demo.DemoFailed as error:
                    failed = str(error)

            print(json.dumps({'sent': fake.sent, 'failed': failed, 'progress': progress.getvalue()}))
            """;

        return JObject.Parse(RunPython(script,
            RepoLayout.PathOf(RepoProject.RouterTests, "Tools", "e2e-rhino-operation-demo.py")));
    }

    /// <summary>仓内源码。<c>bin</c> / <c>obj</c> 下是构建期的拷贝,扫进来会把陈旧副本当成现状。</summary>
    static IEnumerable<string> EnumerateSources(string relativeDirectory, string pattern, SearchOption depth)
    {
        string root = RepoLayout.Resolve(relativeDirectory);
        Assert.True(Directory.Exists(root), $"Directory not found: {relativeDirectory}");

        return Directory
            .EnumerateFiles(root, pattern, depth)
            .Where(path => !path.Split(Path.DirectorySeparatorChar).Any(segment =>
                segment.Equals("bin", StringComparison.OrdinalIgnoreCase)
                || segment.Equals("obj", StringComparison.OrdinalIgnoreCase)
                || segment.Equals("__pycache__", StringComparison.OrdinalIgnoreCase)))
            .OrderBy(x => x, StringComparer.Ordinal);
    }

    static string RunPython(string script) =>
        RunPython(script, Path.Combine(RepoRoot, "skills", "aimo", "scripts", "aimo_router_client.py"));

    static string RunPython(string script, string argument)
    {
        string scriptPath = Path.Combine(Path.GetTempPath(), $"aimo-client-guard-{Guid.NewGuid():N}.py");
        File.WriteAllText(scriptPath, script);
        try
        {
            var info = new ProcessStartInfo("python3")
            {
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            info.ArgumentList.Add(scriptPath);
            info.ArgumentList.Add(argument);

            using Process process = Process.Start(info)
                ?? throw new InvalidOperationException("python3 did not start.");
            string output = process.StandardOutput.ReadToEnd();
            string error = process.StandardError.ReadToEnd();
            process.WaitForExit();
            Assert.True(process.ExitCode == 0, $"reference client failed to build a request: {error}");
            return output;
        }
        finally
        {
            File.Delete(scriptPath);
        }
    }
}
