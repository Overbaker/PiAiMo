// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Diagnostics;
using System.Text.RegularExpressions;
using Newtonsoft.Json.Linq;
using AiMo.Common.Router;
using AiMo.TestSupport;

namespace AiMo.Router.Tests;

/// <summary>
/// 跨语言等价守卫:TypeScript 参考客户端必须与 Python 参考客户端产出**同一个帧**。
///
/// 为什么需要它:<c>ControlPipeNames</c> 说自己是作用域算法的「唯一来源」,但那是就**算法**说的
/// 不是就代码说的 —— 每个客户端都自己复算了整个作用域,因为客户端必须能在**没被告知端点**的情况下
/// 找到 router。三份实现(C# / Python / TypeScript)因此可能各自漂移,而漂移的表现是
/// 「连不上」而不是「编译错」—— 没有守卫的话,代价是有人花一下午查一个哈希。
///
/// 这里比的是**序列化之后**的结果,包括键序:两个客户端的消费方不同(模型读终端 vs harness 读值),
/// 但它们对服务端的承诺必须是同一份。
/// </summary>
public class TsClientParityTests
{
    static readonly string RepoRoot = RepoLayout.Root;

    static string PythonClient => Path.Combine(RepoRoot, "skills", "aimo", "scripts", "aimo_router_client.py");
    static string TypeScriptClient => Path.Combine(RepoRoot, "clients", "ts", "aimo-router-client.ts");

    /// <summary>
    /// 作用域是三份实现里唯一必须逐字节一致的算法。CJK 名字单列一条:两边都必须按 UTF-8 取 MD5,
    /// 谁按本地代码页取都会在中文用户名的机器上静默连错端点。
    /// </summary>
    [Theory]
    [InlineData("alice")]
    [InlineData("yuan")]
    [InlineData("air-hfeng-hkg")]
    [InlineData("张三")]
    public void UserScope_IsIdenticalAcrossClients(string userName)
    {
        string python = RunPython($@"
import sys, json
sys.path.insert(0, sys.argv[1])
import aimo_router_client as rc
print(json.dumps({{""scope"": rc.user_scope({Quote(userName)}), ""pipe"": rc.pipe_path({Quote(userName)})}}, ensure_ascii=False))
", Path.GetDirectoryName(PythonClient)!);

        string node = RunNode($@"
import * as rc from {Quote(TypeScriptClient)};
process.stdout.write(JSON.stringify({{ scope: rc.userScope({Quote(userName)}), pipe: rc.pipePath({Quote(userName)}) }}));
");

        Assert.Equal(JObject.Parse(python).ToString(), JObject.Parse(node).ToString());
    }

    /// <summary>
    /// 三条 lane 的请求信封。UUID 与 deadline 每次都不同,归一化后比其余全部内容**与键序**。
    /// </summary>
    [Fact]
    public void RequestBuilders_ProduceIdenticalFrames()
    {
        string python = RunPython(@"
import sys, json
sys.path.insert(0, sys.argv[1])
import aimo_router_client as rc
print(json.dumps({
  ""code"": rc.code_run(""CODE"", ""HOST"", ""Rhino"", 120, None, None, None, None, ""agent-1"", """"),
  ""code_gh"": rc.code_run(""CODE"", """", ""Grasshopper"", 60, ""DOC"", ""INST"", ""aimo:gh/h=1/d=2/t=3/s=4"", None, ""a"", ""c""),
  ""op"": rc.operation_run(""create_object"", ""1.0.0"", ""HOST"", {""Kind"": ""Sphere""}, ""Rhino"", 120, None, None, None, None, ""a"", """", 7),
  ""compose"": rc.compose_request(""ComponentApply"", ""HOST"", {""x"": 1}, ""Grasshopper"", 300, None, None, ""OUT"", ""a"", """"),
}, ensure_ascii=False))
", Path.GetDirectoryName(PythonClient)!);

        string node = RunNode($@"
import * as rc from {Quote(TypeScriptClient)};
process.stdout.write(JSON.stringify({{
  code: rc.codeRun(""CODE"", {{ hostInstanceId: ""HOST"", targetKind: ""Rhino"", timeoutSeconds: 120, agentId: ""agent-1"" }}),
  code_gh: rc.codeRun(""CODE"", {{ targetKind: ""Grasshopper"", timeoutSeconds: 60, documentId: ""DOC"", instanceId: ""INST"", targetRef: ""aimo:gh/h=1/d=2/t=3/s=4"", agentId: ""a"", conversationId: ""c"" }}),
  op: rc.operationRun(""create_object"", ""1.0.0"", {{ hostInstanceId: ""HOST"", parameters: {{ Kind: ""Sphere"" }}, targetKind: ""Rhino"", timeoutSeconds: 120, agentId: ""a"", expectedGeneration: 7 }}),
  compose: rc.composeRequest(""ComponentApply"", ""HOST"", {{ x: 1 }}, {{ targetKind: ""Grasshopper"", timeoutSeconds: 300, outputPath: ""OUT"", agentId: ""a"" }}),
}}));
");

        Assert.Equal(Normalise(python), Normalise(node));
    }

    /// <summary>
    /// 帧编码:4 字节小端长度前缀 + UTF-8 JSON。CJK 载荷单测,因为它是**字节长度**与**字符长度**
    /// 分岔的地方 —— 按字符数写前缀的实现在纯 ASCII 下完全正常,一遇中文就把对端读到半个帧。
    /// </summary>
    [Fact]
    public void FrameEncoding_IsIdenticalAcrossClients()
    {
        const string payload = @"{""v"":3,""note"":""中文 payload""}";

        string python = RunPython($@"
import sys, json, struct
sys.path.insert(0, sys.argv[1])
import aimo_router_client as rc
body = {Quote(payload)}.encode(""utf-8"")
print(json.dumps({{""hex"": (struct.pack(""<I"", len(body)) + body).hex()}}))
", Path.GetDirectoryName(PythonClient)!);

        string node = $@"
const body = Buffer.from({Quote(payload)}, ""utf8"");
const header = Buffer.allocUnsafe(4);
header.writeUInt32LE(body.length, 0);
process.stdout.write(JSON.stringify({{ hex: Buffer.concat([header, body]).toString(""hex"") }}));
";

        Assert.Equal(JObject.Parse(python).ToString(), JObject.Parse(RunNode(node)).ToString());
    }

    /// <summary>
    /// 两个客户端对同一个错用必须给**同一个退出码**。退出码是调用方唯一能机械分辨的信号,
    /// 而这些拒绝全部发生在**发请求之前** —— 它们保护的是「别把一个注定被拒的帧送出去」。
    /// </summary>
    [Theory]
    [InlineData(new[] { "pipe-name", "--pipe-user", "" }, 2)]
    [InlineData(new[] { "pipe-name", "--pipe-user", "DOMAIN\\user" }, 2)]
    [InlineData(new[] { "execute", "--host-instance-id", "X", "--code", "Y" }, 2)]
    [InlineData(new[] { "operation", "--host-instance-id", "X", "--agent-id", "a", "--operation", "foo" }, 2)]
    [InlineData(new[] { "execute", "--agent-id", "a", "--code", "Y" }, 2)]
    public void PreflightRefusals_ShareExitCodes(string[] argv, int expected)
    {
        Assert.Equal(expected, RunClientCli("python3", new[] { PythonClient }, argv));
        Assert.Equal(expected, RunClientCli("node", new[] { "--experimental-strip-types", TypeScriptClient }, argv));
    }

    /// <summary>
    /// 🔴 **两个客户端都必须认得服务端的每一个动词。**
    ///
    /// 这条守卫是补上来的：新增 `Sequence` 时，Python 侧被
    /// `RouterGuardTests.ReferenceClient_ExistsAndSpeaksTheSameProtocol` 当场拦下，
    /// 而 TS 侧**一片绿** —— 本套等价测试当时只比对作用域算法、请求构造与分帧，
    /// 从不问「动词表齐不齐」。于是「两个客户端都要加」这条要求，只有一个客户端被真的守着。
    ///
    /// 按 `KnownVerbs` 驱动而不是写死列表：写死的话，下一个动词又会以同样的方式溜过去。
    /// </summary>
    [Fact]
    public void BothClients_KnowEveryServerVerb()
    {
        string python = File.ReadAllText(PythonClient);
        string typescript = File.ReadAllText(TypeScriptClient);

        foreach (string verb in RouterControlPipeProtocol.KnownVerbs)
        {
            Assert.True(python.Contains($"\"{verb}\"", StringComparison.Ordinal),
                $"the Python client does not know the '{verb}' verb");
            Assert.True(typescript.Contains($"\"{verb}\"", StringComparison.Ordinal),
                $"the TypeScript client does not know the '{verb}' verb");
        }
    }

    /// <summary>
    /// 仓库里有**两份** TS 客户端,且必须逐字节相同。
    ///
    /// 为什么要两份:`clients/ts/` 是 canonical 位置(与 Python 客户端并列的参考实现),
    /// 但**部署成 skill bundle 后只有 `aimo/SKILL.md` + `aimo/scripts/`** —— 仓库根的
    /// `clients/` 整个目录不进 bundle。SKILL.md 里的命令必须在 bundle 里能解析,
    /// 所以 `skills/aimo/scripts/` 也得有一份。
    ///
    /// 这正是 2026-08-26 那次真机失败的成因:文档写 `node clients/ts/...`,
    /// 在作者的工作目录里永远成立、在部署产物里永远不成立,本地怎么测都测不出来。
    /// 既有的 SkillDocsGuardTests 只查 flag 完整性,不查路径可达性,拦不住。
    /// </summary>
    [Fact]
    public void BundledCopy_IsIdenticalToCanonical()
    {
        string bundled = Path.Combine(RepoRoot, "skills", "aimo", "scripts", "aimo-router-client.ts");
        Assert.True(File.Exists(bundled),
            "skills/aimo/scripts/aimo-router-client.ts is missing. SKILL.md points there because the "
            + "repo-root clients/ directory does not ship in the skill bundle; without this copy every "
            + "documented command fails with MODULE_NOT_FOUND on a deployed machine.");

        Assert.True(
            File.ReadAllBytes(TypeScriptClient).AsSpan().SequenceEqual(File.ReadAllBytes(bundled)),
            "The bundled TS client has drifted from clients/ts/aimo-router-client.ts. "
            + "Copy the canonical one over it; two editable copies of the same contract is exactly "
            + "the drift this repository keeps arguing against.");
    }

    // -- helpers ---------------------------------------------------------------

    /// <summary>UUID 与 deadline 每次都变;其余一切(含键序)都必须一致。</summary>
    static string Normalise(string json)
    {
        string normalised = Regex.Replace(json,
            @"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", "<UUID>");
        normalised = Regex.Replace(normalised, @"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", "<DEADLINE>");
        return JObject.Parse(normalised).ToString();
    }

    static string Quote(string value) => Newtonsoft.Json.JsonConvert.ToString(value);

    static string RunPython(string script, string argument) =>
        RunScript("python3", ".py", script, Array.Empty<string>(), new[] { argument });

    static string RunNode(string script) =>
        RunScript("node", ".mts", script, new[] { "--experimental-strip-types" }, Array.Empty<string>());

    static string RunScript(string exe, string suffix, string script, string[] before, string[] after)
    {
        string scriptPath = Path.Combine(Path.GetTempPath(), $"aimo-parity-{Guid.NewGuid():N}{suffix}");
        File.WriteAllText(scriptPath, script);
        try
        {
            var info = new ProcessStartInfo(exe) { RedirectStandardOutput = true, RedirectStandardError = true };
            foreach (string arg in before) info.ArgumentList.Add(arg);
            info.ArgumentList.Add(scriptPath);
            foreach (string arg in after) info.ArgumentList.Add(arg);

            using Process process = Process.Start(info)
                // 说清楚缺的是什么:一个静默跳过的守卫,正是这个仓库反复警告的那种「看不见的漂移」。
                ?? throw new InvalidOperationException(
                    $"'{exe}' did not start. The cross-language parity guard needs it on PATH " +
                    "(node must be >= 22.6 for --experimental-strip-types).");
            string output = process.StandardOutput.ReadToEnd();
            string error = process.StandardError.ReadToEnd();
            process.WaitForExit();
            Assert.True(process.ExitCode == 0, $"{exe} reference client failed: {error}");
            return output;
        }
        finally
        {
            File.Delete(scriptPath);
        }
    }

    static int RunClientCli(string exe, string[] clientArgs, string[] argv)
    {
        var info = new ProcessStartInfo(exe) { RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (string arg in clientArgs) info.ArgumentList.Add(arg);
        foreach (string arg in argv) info.ArgumentList.Add(arg);

        using Process process = Process.Start(info)
            ?? throw new InvalidOperationException($"'{exe}' did not start.");
        process.StandardOutput.ReadToEnd();
        process.StandardError.ReadToEnd();
        process.WaitForExit();
        return process.ExitCode;
    }
}
