// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Compile;

namespace AiMo.Router.Tests;

/// <summary>
/// 产物回收的触发点(task 3.8)。
///
/// 四个触发点缺一不可,而其中三个是**边沿触发** —— 它们只在"刚刚发生了什么"的那一刻有效。
/// 没有回收器把这些边沿接起来,组合根里就只剩一个从不被调用的 <c>Sweep</c>,
/// 而纯 agent 使用的机器上产物会一直堆到磁盘满 —— 那正是现状。
/// </summary>
public class ArtifactReclaimerTests : IDisposable
{
    readonly string root = Path.Combine(Path.GetTempPath(), $"aimo-reclaim-{Guid.NewGuid():N}");

    public ArtifactReclaimerTests() => Directory.CreateDirectory(root);

    public void Dispose()
    {
        try { Directory.Delete(root, recursive: true); } catch (IOException) { }
    }

    CompiledResult WriteGroup(string name, TimeSpan age = default)
    {
        string dll = Path.Combine(root, name + ".dll");
        string pdb = Path.Combine(root, name + ".pdb");
        File.WriteAllText(dll, "MZ");
        File.WriteAllText(pdb, "pdb");
        if (age != default)
        {
            DateTime stamp = DateTime.UtcNow - age;
            File.SetCreationTimeUtc(dll, stamp);
            File.SetCreationTimeUtc(pdb, stamp);
        }
        return new CompiledResult(dll, pdb);
    }

    /// <summary>
    /// 启动即扫一遍。上一任 router 崩溃留下的产物**只有这一次机会**被清掉 ——
    /// 它们没被任何人跟踪,而边沿触发的三个点永远不会为它们触发。
    /// </summary>
    [Fact]
    public async Task StartSweepsOrphansLeftByAPreviousProcess()
    {
        WriteGroup("orphan", age: TimeSpan.FromHours(48));
        var store = new CompilationArtifactStore(root);

        await using var reclaimer = new ArtifactReclaimer(store);
        reclaimer.Start();

        Assert.False(File.Exists(Path.Combine(root, "orphan.dll")));
        Assert.True(reclaimer.GroupsReclaimed >= 1);
    }

    /// <summary>年轻的孤儿很可能属于另一个正在运行的进程 —— 删它就是删别人正在装载的文件。</summary>
    [Fact]
    public async Task YoungOrphansSurvive()
    {
        WriteGroup("fresh");
        var store = new CompilationArtifactStore(root);

        await using var reclaimer = new ArtifactReclaimer(store);
        reclaimer.Start();

        Assert.True(File.Exists(Path.Combine(root, "fresh.dll")));
    }

    /// <summary>最后一张凭据放掉是一个边沿:那一刻这一组可能立刻就可删了。</summary>
    [Fact]
    public async Task ReleasingTheLastLeaseTriggersASweep()
    {
        var store = new CompilationArtifactStore(
            root, minimumAge: TimeSpan.Zero, quarantine: TimeSpan.Zero, orphanAge: TimeSpan.Zero);
        CompiledResult result = WriteGroup("released");
        CompilationLease lease = store.Register(result, cacheReferenced: false);

        await using var reclaimer = new ArtifactReclaimer(
            store, interval: TimeSpan.FromHours(1), debounce: TimeSpan.FromMilliseconds(10));
        reclaimer.Start();

        Assert.True(File.Exists(result.DllPath), "reclaimed while a lease was still held");

        lease.Dispose();
        await WaitUntil(() => !File.Exists(result.DllPath));
    }

    /// <summary>缓存淘汰是另一个边沿:缓存这一路的引用刚刚消失。</summary>
    [Fact]
    public async Task CacheEvictionTriggersASweep()
    {
        var store = new CompilationArtifactStore(
            root, minimumAge: TimeSpan.Zero, quarantine: TimeSpan.Zero, orphanAge: TimeSpan.Zero);
        CompiledResult result = WriteGroup("cached");
        store.Register(result, cacheReferenced: true).Dispose();

        await using var reclaimer = new ArtifactReclaimer(
            store, interval: TimeSpan.FromHours(1), debounce: TimeSpan.FromMilliseconds(10));
        reclaimer.Start();

        Assert.True(File.Exists(result.DllPath), "reclaimed while the cache still referenced it");

        store.OnCacheEvicted(Path.GetFileNameWithoutExtension(result.DllPath));
        await WaitUntil(() => !File.Exists(result.DllPath));
    }

    /// <summary>编译器把缓存淘汰接到回收器上,不需要另维护一张 键→组 的表。</summary>
    [Fact]
    public void CompilerWiresCacheEvictionToTheArtifactStore()
    {
        var cache = new CompilationCache(capacity: 1);
        var store = new CompilationArtifactStore(
            root, minimumAge: TimeSpan.Zero, quarantine: TimeSpan.Zero, orphanAge: TimeSpan.FromHours(24));
        _ = new RhinoScriptsCompiler(cache, store);

        CompiledResult first = WriteGroup("evicted");
        store.Register(first, cacheReferenced: true).Dispose();
        cache.Add(new CompilationCacheKey("k1"), new CompilationCacheEntry(first, ""));
        Assert.False(store.IsReclaimable(Path.GetFileNameWithoutExtension(first.DllPath)));

        // 容量 1:插第二条就把第一条挤出去,编译器的订阅应当据此解除缓存引用。
        cache.Add(new CompilationCacheKey("k2"), new CompilationCacheEntry(WriteGroup("kept"), ""));

        Assert.True(store.IsReclaimable(Path.GetFileNameWithoutExtension(first.DllPath)));
    }

    static async Task WaitUntil(Func<bool> condition)
    {
        for (int i = 0; i < 200 && !condition(); i++) await Task.Delay(10);
        Assert.True(condition(), "condition never became true");
    }
}
