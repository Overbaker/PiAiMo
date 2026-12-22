// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Compile;

namespace AiMo.Router
{
    /// <summary>
    /// 编译产物的后台回收。
    ///
    /// 四个触发点缺一不可:
    /// ①**启动时** —— 上一任 router 崩溃留下的产物只有这一次机会被清掉;
    /// ②**缓存淘汰或过期后** —— 缓存这一路的引用刚刚消失,这一组可能立刻就可删了;
    /// ③**最后一张凭据放掉后** —— 执行刚结束,同上;
    /// ④**每 15 分钟** —— 前三个都是边沿触发,只有它能兜住任何漏掉的边沿。
    ///
    /// 边沿触发会**去抖**:一次并发批量结束会连着放掉十几张凭据,每张都立刻扫一遍目录纯属浪费。
    /// </summary>
    public sealed class ArtifactReclaimer : IAsyncDisposable
    {
        public static readonly TimeSpan DefaultInterval = TimeSpan.FromMinutes(15);
        public static readonly TimeSpan DefaultDebounce = TimeSpan.FromSeconds(5);

        readonly CompilationArtifactStore store;
        readonly CancellationTokenSource stopping = new();
        readonly SemaphoreSlim wakeup = new(0, 1);
        readonly TimeSpan interval;
        readonly TimeSpan debounce;

        Task? loop;

        public ArtifactReclaimer(CompilationArtifactStore store, TimeSpan? interval = null, TimeSpan? debounce = null)
        {
            this.store = store ?? throw new ArgumentNullException(nameof(store));
            this.interval = interval ?? DefaultInterval;
            this.debounce = debounce ?? DefaultDebounce;
        }

        /// <summary>累计删除的产物组数。守卫与真机验证据此确认回收真的发生过。</summary>
        public int GroupsReclaimed { get; private set; }

        /// <summary>是否已启动。组合根守卫断言这一条 —— 注册了却没启动等于没有回收。</summary>
        public bool IsRunning => loop != null && !stopping.IsCancellationRequested;

        public void Start()
        {
            if (loop != null) throw new InvalidOperationException("Reclaimer already started.");

            store.BecameReclaimable += OnBecameReclaimable;
            GroupsReclaimed += store.Sweep();
            loop = Task.Run(RunAsync);
        }

        void OnBecameReclaimable(string group)
        {
            // 只是敲一下门。真正的清扫在循环里做,且被去抖窗口合并。
            try
            {
                wakeup.Release();
            }
            catch (SemaphoreFullException)
            {
                // 已经有一次待处理的唤醒了 —— 再敲一次没有新信息。
            }
            catch (ObjectDisposedException)
            {
            }
        }

        async Task RunAsync()
        {
            while (!stopping.IsCancellationRequested)
            {
                try
                {
                    // 用带超时的 WaitAsync,而**不是** `WhenAny(WaitAsync, Delay)`:
                    // 后者在定时器赢的时候会把那次 WaitAsync 丢在信号量上,
                    // 于是下一个边沿信号被这个孤儿等待者吃掉 —— 该立刻发生的清扫被推迟整整一个周期。
                    bool signalled = await wakeup.WaitAsync(interval, stopping.Token).ConfigureAwait(false);

                    if (signalled)
                    {
                        // 去抖:一次批量结束会连着放掉十几张凭据,合并成一次清扫。
                        await Task.Delay(debounce, stopping.Token).ConfigureAwait(false);
                    }
                    GroupsReclaimed += store.Sweep();
                }
                catch (OperationCanceledException)
                {
                    return;
                }
                catch (Exception)
                {
                    // 回收失败不该拖垮 router。删不掉的组下一轮还会再看到。
                }
            }
        }

        int disposed;

        /// <summary>**幂等** —— 正常关停会经过两条路径(显式收尾 + 作用域退出),第二次不该炸。</summary>
        public async ValueTask DisposeAsync()
        {
            if (Interlocked.Exchange(ref disposed, 1) != 0) return;

            store.BecameReclaimable -= OnBecameReclaimable;
            stopping.Cancel();
            if (loop != null)
            {
                try
                {
                    await loop.ConfigureAwait(false);
                }
                catch (Exception)
                {
                }
            }
            stopping.Dispose();
            wakeup.Dispose();
        }
    }
}
