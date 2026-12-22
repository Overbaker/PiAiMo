// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Threading;
using System.Threading.Tasks;

namespace AiMo.Common.Threading
{
    /// <summary>
    /// 宿主 UI 线程的唯一提交入口。不变量:交给本接口的委托恒在 UI 线程执行;pipe 工作线程禁止直接碰宿主对象。
    ///
    /// **两条 lane 共用一份**:Rhino 与 Grasshopper 跑在同一个 UI 线程上,各写一套编组只会让松的那套
    /// 成为整个系统的下限 —— 实测过一次:GH lane 用本调度器连跑十余次 operation 零挂起,
    /// 而 Rhino lane 直接调 `RhinoApp.InvokeAndWait`,两个并发请求就把 UI 委托队列**永久堵死**
    /// (真机栈:`Thread.Sleep` ← `InvokeAndWait` ← `CreateSession`,UI 线程本身空闲)。
    /// </summary>
    public interface IUiDispatcher
    {
        bool IsOnUiThread { get; }

        /// <summary>提交并等待完成。委托抛出的异常原样传播给调用方。</summary>
        void Invoke(Action action);

        Task InvokeAsync(Action action, CancellationToken cancellationToken);
    }

    /// <summary>
    /// 纯核实现:UI 线程亲和性经两个委托注入(post = 投递到 UI 线程,isOnUiThread = 当前线程判定),
    /// 因而可脱离 RhinoCommon/Grasshopper 在本机验证「宿主写全在 UI 线程」不变量。
    /// 已在 UI 线程时就地执行,避免自投递后再等待自己造成的死锁。
    ///
    /// **投递 + 自持 TaskCompletionSource 等待**,而不是调用宿主的「投递并等待」原语:
    /// 后者的等待状态归宿主管,多线程并发调用时会相互踩(实测会永久卡死);这里每次调用
    /// 自带一个独立的完成源,并发安全性不依赖宿主实现。
    /// </summary>
    public sealed class UiDispatcher : IUiDispatcher
    {
        readonly Action<Action> post;
        readonly Func<bool> isOnUiThread;

        public UiDispatcher(Action<Action> post, Func<bool> isOnUiThread)
        {
            if (post == null) throw new ArgumentNullException(nameof(post));
            if (isOnUiThread == null) throw new ArgumentNullException(nameof(isOnUiThread));
            this.post = post;
            this.isOnUiThread = isOnUiThread;
        }

        public bool IsOnUiThread
        {
            get { return isOnUiThread(); }
        }

        public void Invoke(Action action)
        {
            if (action == null) throw new ArgumentNullException(nameof(action));
            if (isOnUiThread())
            {
                action();
                return;
            }
            // GetResult 原样重抛委托异常(不包成 AggregateException)。
            InvokeAsync(action, CancellationToken.None).GetAwaiter().GetResult();
        }

        public Task InvokeAsync(Action action, CancellationToken cancellationToken)
        {
            if (action == null) throw new ArgumentNullException(nameof(action));
            if (cancellationToken.IsCancellationRequested)
            {
                return Task.FromCanceled(cancellationToken);
            }

            var completion = new TaskCompletionSource<object>(TaskCreationOptions.RunContinuationsAsynchronously);
            post(() =>
            {
                if (cancellationToken.IsCancellationRequested)
                {
                    completion.TrySetCanceled(cancellationToken);
                    return;
                }
                try
                {
                    action();
                    completion.TrySetResult(null);
                }
                catch (Exception ex)
                {
                    completion.TrySetException(ex);
                }
            });
            return completion.Task;
        }
    }
}
