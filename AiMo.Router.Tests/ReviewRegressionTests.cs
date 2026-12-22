// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Execution;
using AiMo.Common.Targeting;
using AiMo.Router.Core;
using AiMo.Router.Core.Composer;
using AiMo.Router.Core.Runs;
using AiMo.Router.Tests.Support;
using AiMo.Compile;
using CsCheck;
using Newtonsoft.Json.Linq;

namespace AiMo.Router.Tests;

/// <summary>
/// 交叉审查暴露出来的缺陷,逐条钉住。
///
/// 它们的共同点是**都不会让任何既有断言变红**:无界的 Print 只有在跑满十分钟时才吃光内存,
/// 属性序敏感的摘要只有在客户端换个书写顺序重投时才拒绝合法重试,
/// 而"已终态但报告为 null"只存在于两条指令之间的那一瞬。没有这些用例,它们会一直活着。
/// </summary>
public class ReviewRegressionTests
{
    [Fact]
    public void PrintSink_StopsAtItsBound_AndSaysSo()
    {
        var sink = new BoundedPrintSink(maxLines: 10, maxBytes: 1024);

        for (int i = 0; i < 1000; i++) sink.Add($"line {i}");

        string[] snapshot = sink.ToArray();
        Assert.Equal(11, snapshot.Length);              // 10 行 + 一行截断说明
        Assert.Equal(990, sink.Dropped);
        Assert.Contains("dropped", snapshot[^1], StringComparison.Ordinal);
    }

    /// <summary>
    /// 按字节设界,而且**单行也算数**。
    ///
    /// 只看"已经存了多少"再无条件收下整行,等于允许一行任意大:第一条就是 15 MiB 的 base64 时,
    /// 预算是 2 MiB 也拦不住,产出的报告会超过 16 MiB 分帧上限 —— 运行成功了,结果永远取不回来。
    /// 断言的是那条真正的不变量:**产出的总字节数不超过预算**。
    /// </summary>
    [Fact]
    public void PrintSink_BoundsBytes_IncludingASingleOversizedLine()
    {
        const int budget = 64;
        var sink = new BoundedPrintSink(maxLines: 1000, maxBytes: budget);

        sink.Add(new string('x', 128));
        sink.Add("dropped because the byte budget is already spent");

        string[] snapshot = sink.ToArray();
        int stored = snapshot.Take(snapshot.Length - 1).Sum(line => System.Text.Encoding.UTF8.GetByteCount(line));

        Assert.True(stored <= budget, $"stored {stored} bytes against a {budget} byte budget");
        Assert.True(sink.Dropped >= 1);
        Assert.Contains("dropped", snapshot[^1], StringComparison.Ordinal);
    }

    /// <summary>裁剪不得切断代理对 —— 半个字符会让整份报告的 JSON 编码出问题。</summary>
    [Fact]
    public void PrintSink_ClipsOnCharacterBoundaries()
    {
        var sink = new BoundedPrintSink(maxLines: 10, maxBytes: 7);
        sink.Add(string.Concat(Enumerable.Repeat("😀", 8)));   // 每个 4 字节

        string clipped = sink.ToArray()[0];

        Assert.True(System.Text.Encoding.UTF8.GetByteCount(clipped) <= 7);
        // 落单的代理会被编码成 U+FFFD,于是往返不再相等 —— 这条比"逐字符查代理"准确,
        // 因为一个完整的代理**对**本来就该留下。
        Assert.Equal(clipped, System.Text.Encoding.UTF8.GetString(System.Text.Encoding.UTF8.GetBytes(clipped)));
        Assert.Equal("😀", clipped);
    }

    [Fact]
    public void PrintSink_UntruncatedOutputCarriesNoExtraLine()
    {
        var sink = new BoundedPrintSink();
        sink.Add("only");

        Assert.Equal(new[] { "only" }, sink.ToArray());
        Assert.Equal(0, sink.Dropped);
    }

    /// <summary>
    /// JSON 对象的属性顺序无语义。摘要对它敏感,就意味着同一份参数换个书写顺序重投会被判成
    /// "RunId 被复用"并拒绝 —— 而幂等的全部用处正是让重试安全。
    /// </summary>
    [Fact]
    public void Digest_IgnoresJsonPropertyOrder()
    {
        Guid runId = Guid.NewGuid();

        SkillRunRequest first = Requests.Operation("get_document_summary", runId);
        first.Parameters = JObject.Parse("""{"x":1,"nested":{"a":1,"b":2},"y":[1,2]}""");

        SkillRunRequest reordered = Requests.Operation("get_document_summary", runId);
        reordered.Parameters = JObject.Parse("""{"y":[1,2],"nested":{"b":2,"a":1},"x":1}""");

        Assert.Equal(RouterRequestDigest.Of(first), RouterRequestDigest.Of(reordered));
    }

    /// <summary>数组顺序**有**语义 —— 排序会把 [1,2] 与 [2,1] 判成同一件事。</summary>
    [Fact]
    public void Digest_StillSeesArrayOrder()
    {
        Guid runId = Guid.NewGuid();

        SkillRunRequest ascending = Requests.Operation("get_document_summary", runId);
        ascending.Parameters = JObject.Parse("""{"points":[1,2]}""");

        SkillRunRequest descending = Requests.Operation("get_document_summary", runId);
        descending.Parameters = JObject.Parse("""{"points":[2,1]}""");

        Assert.NotEqual(RouterRequestDigest.Of(ascending), RouterRequestDigest.Of(descending));
    }

    /// <summary>
    /// PBT:`IsTerminal` 为真 ⟺ 报告可取。
    /// 闸门先置位、报告后写入的顺序会露出一瞬「已终态却什么都取不到」——
    /// 那一瞬里 `GetRun` 回一个空快照,`CancelRun` 回 AlreadyTerminal,两者都对不上账。
    /// </summary>
    [Fact]
    public void TerminalIsNeverVisibleBeforeItsReport() =>
        Gen.Int[2, 8].Sample(readers =>
        {
            Guid runId = Guid.NewGuid();
            using var entry = new RouterRunEntry(runId, "d", DateTimeOffset.UtcNow, default);
            var start = new ManualResetEventSlim(false);
            var torn = 0;

            Task[] observers = Enumerable.Range(0, readers).Select(_ => Task.Run(() =>
            {
                start.Wait();
                for (int i = 0; i < 2000; i++)
                {
                    RouterRunModel model = entry.ToModel();
                    if (model.State == RouterRunState.Terminal && model.Report == null)
                    {
                        Interlocked.Increment(ref torn);
                    }
                }
            })).ToArray();

            Task writer = Task.Run(() =>
            {
                start.Set();
                entry.TryComplete(ExecutionReport.Succeeded(runId), DateTimeOffset.UtcNow);
            });

            Task.WaitAll(observers.Append(writer).ToArray());
            Assert.Equal(0, torn);
        }, iter: 40);

    /// <summary>
    /// 重投一次 scaffold:必须拿回**原样的**结果,包括那段生成的代码 ——
    /// scaffold 的产出就是它,只回一份报告等于"没重跑,也没给你要的东西"。
    /// </summary>
    [Fact]
    public async Task ReplayedCompose_ReturnsTheOriginalPayload()
    {
        var router = new RouterExecutionService(
            new FakeHostTransport(), new FakeScriptCompiler(), timeouts: TestTimeouts.Fast);
        router.Lifecycle.TryBeginListening();
        using (router)
        {
            var command = new ComposerCommand
            {
                RunId = Guid.NewGuid(),
                Action = ComposerAction.ComponentScaffold,
                Spec = JObject.Parse("""
{
  "displayLabel": "Replayed",
  "summary": "Scaffold only.",
  "inputs": [],
  "outputs": [],
  "body": [ "Result = 1;" ]
}
"""),
                Target = new SkillRunTargetSelector { Kind = TargetKind.Grasshopper },
                DeadlineUtc = DateTimeOffset.UtcNow.AddMinutes(1),
            };

            ComposerResult first = await router.ComposeAsync(command, CancellationToken.None);
            ComposerResult replay = await router.ComposeAsync(command, CancellationToken.None);

            Assert.True(first.Ok);
            Assert.NotEmpty(first.Code);
            Assert.Same(first, replay);
        }
    }

    /// <summary>
    /// 缓存说命中、产物已被回收 —— 凭据必须**取不到**。
    /// 取得到就意味着一个不存在的 DLL 路径会被交给宿主,而失败会发生在装载时,
    /// 报出来的原因与真正的原因毫无关系。
    /// </summary>
    [Fact]
    public void ReclaimedArtifacts_CannotBeLeased()
    {
        string root = Path.Combine(Path.GetTempPath(), $"aimo-lease-{Guid.NewGuid():N}");
        Directory.CreateDirectory(root);
        try
        {
            var store = new CompilationArtifactStore(root, minimumAge: TimeSpan.Zero, quarantine: TimeSpan.Zero);
            var result = new CompiledResult(Path.Combine(root, "g.dll"), Path.Combine(root, "g.pdb"));
            File.WriteAllText(result.DllPath, "MZ");

            store.Register(result, cacheReferenced: true).Dispose();
            Assert.True(store.TryAcquire(result, out CompilationLease live));
            live.Dispose();

            // 缓存淘汰 + 清扫 —— 这一组从此不该再发得出凭据。
            store.OnCacheEvicted("g");
            store.Sweep();

            Assert.False(store.TryAcquire(result, out _));
        }
        finally
        {
            try { Directory.Delete(root, recursive: true); } catch (IOException) { }
        }
    }

    /// <summary>
    /// 从未登记过的产物同样发不出凭据。这一条挡的是「绕过缓存直接拿路径去执行」——
    /// 那正是凭据制度要消灭的东西。
    /// </summary>
    [Fact]
    public void UntrackedArtifacts_CannotBeLeased()
    {
        var store = new CompilationArtifactStore(Path.Combine(Path.GetTempPath(), "aimo-untracked"));
        Assert.False(store.TryAcquire(new CompiledResult("/nope/ghost.dll", "/nope/ghost.pdb"), out _));
    }

    /// <summary>
    /// 正常关停会经过两条 dispose 路径(显式收尾 + 作用域退出)。
    /// 第二次撞上已 dispose 的 CTS,一次干净的关停就以 ObjectDisposedException 收场。
    /// </summary>
    [Fact]
    public async Task ShutdownFollowedByDispose_DoesNotThrow()
    {
        var host = new AiMo.Router.RouterHost(new FakeHostTransport());
        host.StartCore();

        await host.ShutdownAsync(TimeSpan.FromSeconds(1));
        await host.DisposeAsync();
        await host.DisposeAsync();
    }
}
