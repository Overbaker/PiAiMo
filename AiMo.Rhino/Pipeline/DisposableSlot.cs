// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Threading;

namespace AiMo.Rhino.Pipeline
{
    /// <summary>
    /// 单槽快照缓存(task 8.2)。读者取一次 <see cref="Current"/> 得到一个**快照**,此后无论谁替换槽位,
    /// 手里这个对象都不会被换掉;替换时旧对象由 <see cref="Replace"/> **返回**给调用方,由它决定何时释放。
    ///
    /// 解决的是这条真实竞态:程序集加载被刻意放在 pipe 线程(不阻塞 UI),而命令回调在 UI 线程读它 ——
    /// 旧写法 `currentAssembly?.Dispose(); … currentAssembly = assembly;` 会让一个正在跑 `Main` 的
    /// 交互重跑脚下的程序集被换掉甚至释放。槽位本身只做「换出并交还旧值」这一件事,**不替调用方决定释放时机**:
    /// 生产代码把「替换 + 释放旧值」整体放到 UI 线程做,于是与同在 UI 线程的读者天然互斥,不需要锁或引用计数。
    ///
    /// 纯逻辑、无 RhinoCommon 依赖,可 source-link 进 net8 测试工程。
    /// </summary>
    public sealed class DisposableSlot<T> where T : class, IDisposable
    {
        T current;

        /// <summary>当前快照;空槽返回 null。读者应只取一次并全程使用同一个引用。</summary>
        public T Current => Volatile.Read(ref current);

        /// <summary>
        /// 换入 <paramref name="next"/>(可为 null 表示清空),**返回被换出的旧值**(可能为 null)。
        /// 释放旧值是调用方的责任 —— 只有调用方知道此刻是否已与读者互斥。
        /// </summary>
        public T Replace(T next)
        {
            // 必须原子换出。先读后写(哪怕都是 Volatile)不是原子的:两个并发替换者会读到同一个 previous,
            // 于是同一份程序集被交还两次(重复释放)、另一份则一次都没交出去(泄漏)。
            // 生产上替换都在 UI 线程串行,但把这条正确性押在调用方的线程纪律上,迟早会被下一个调用点破坏。
            T previous = Interlocked.Exchange(ref current, next);
            return ReferenceEquals(previous, next) ? null : previous;
        }
    }
}
