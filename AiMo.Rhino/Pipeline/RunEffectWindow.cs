// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Threading;
using AiMo.Common.Execution;

namespace AiMo.Rhino.Pipeline
{
    /// <summary>
    /// 文档变更事件源抽象(seam)。真机适配器 <c>RhinoDocEffectSource</c> 订阅 RhinoDoc 的对象事件并按目标文档过滤;
    /// 测试注入假实现,使 <see cref="RunEffectWindow"/> 的开窗/关窗逻辑无 RhinoCommon 依赖、可 source-link 单测。
    /// </summary>
    public interface IDocumentEffectSource
    {
        /// <summary>
        /// 订阅一个类别(<see cref="ObservedEffectKinds"/>),把事件转给 <paramref name="sink"/>;返回的句柄退订。
        /// 无法订阅时抛出 —— 该类别随即列为未观测。处理器自身失败时应调用 <see cref="EffectObservation.Failed"/>。
        /// </summary>
        IDisposable Subscribe(string kind, EffectObservation sink);
    }

    /// <summary>
    /// 一次代码执行的副作用观测窗口(aimo-continuation-integrity task 4.1/4.2)。
    ///
    /// 在脚本任何代码(<c>InvokeOnLoadOnce</c>/<c>BeforeMain</c>/<c>Main</c>)运行之前 <see cref="Open"/>,
    /// 在回滚/清理**之后** <see cref="Close"/>:回滚引发的删除事件因此计入净效果,报告的
    /// <c>RolledBack</c>/<c>UndoRecordComplete</c> 也取自已经定局的 <see cref="RunUndoScope"/>。
    /// 异常路径同样关窗;<see cref="Dispose"/> 只负责退订,供 finally 兜底(幂等)。
    ///
    /// 订阅是**逐类**的:任一类别订阅失败只让该类别列为未观测,其余类别照常观测 —— 永不因为没看到事件而报 0。
    /// </summary>
    public sealed class RunEffectWindow : IDisposable
    {
        readonly List<IDisposable> _subscriptions = new List<IDisposable>();
        readonly EffectObservation _observation = new EffectObservation();
        EffectSet _result;
        int _unsubscribed;

        RunEffectWindow() { }

        public EffectObservation Observation => _observation;

        public static RunEffectWindow Open(IDocumentEffectSource source)
        {
            if (source == null)
            {
                throw new ArgumentNullException(nameof(source));
            }
            var window = new RunEffectWindow();
            foreach (string kind in ObservedEffectKinds.Objects)
            {
                try
                {
                    IDisposable subscription = source.Subscribe(kind, window._observation);
                    if (subscription != null)
                    {
                        window._subscriptions.Add(subscription);
                    }
                    window._observation.Observing(kind);
                }
                catch
                {
                    // 观测是附加事实,绝不能挡住执行:订阅不上就如实列为未观测。
                    window._observation.Unobserved(kind);
                }
            }
            return window;
        }

        /// <summary>
        /// undo 记录已关闭或回滚完成。此后观测到的变更不在那条记录里,报告的 UndoRecordComplete 为 false
        /// (清理阶段 —— 目标清除、程序集释放 —— 仍在窗口内,它们若改了文档就会落到这里)。
        /// </summary>
        public void UndoSettled() => _observation.UndoSettled();

        /// <summary>
        /// 关窗并产出报告(恰一次;重复调用返回同一份)。<paramref name="undoScope"/> 为空 = 本 run 未开 undo 记录:
        /// 未回滚、无完整撤销记录。
        /// </summary>
        public EffectSet Close(RunUndoScope undoScope)
        {
            if (_result == null)
            {
                bool rolledBack = undoScope != null && undoScope.RolledBack;
                bool undoRecordComplete = undoScope != null && undoScope.ToUndoInfo().Complete;
                _result = _observation.Stop(rolledBack, undoRecordComplete);
            }
            Unsubscribe();
            return _result;
        }

        public void Dispose()
        {
            Unsubscribe();
        }

        void Unsubscribe()
        {
            if (Interlocked.Exchange(ref _unsubscribed, 1) != 0)
            {
                return;
            }
            foreach (IDisposable subscription in _subscriptions)
            {
                try
                {
                    subscription.Dispose();
                }
                catch
                {
                    // 退订失败只会留一个已停止的处理器(Stop 之后的事件一律忽略),不影响报告与执行结果。
                }
            }
            _subscriptions.Clear();
        }
    }

    /// <summary>
    /// 多事件订阅的**事务**组合:按序订阅,任一步抛出就把已订阅的逆序退掉再抛 —— 绝不留下半个订阅
    /// (例如 AddRhinoObject 已挂上、UndeleteRhinoObject 失败,那个 Add 处理器必须摘掉)。
    /// 返回的句柄退订全部,幂等(Interlocked)。
    /// </summary>
    public static class EffectSubscription
    {
        public static IDisposable Transactional(params (Action subscribe, Action unsubscribe)[] steps)
        {
            if (steps == null)
            {
                throw new ArgumentNullException(nameof(steps));
            }
            var done = new List<Action>();
            try
            {
                foreach ((Action subscribe, Action unsubscribe) in steps)
                {
                    subscribe();
                    done.Add(unsubscribe);
                }
            }
            catch
            {
                RemoveAll(done);
                throw;
            }
            return new Handle(done);
        }

        static void RemoveAll(List<Action> unsubscribes)
        {
            for (int i = unsubscribes.Count - 1; i >= 0; i--)
            {
                try
                {
                    unsubscribes[i]();
                }
                catch
                {
                    // 退订失败只留下一个会被 Stop 后忽略的处理器;不能让它掩盖原始的订阅失败。
                }
            }
        }

        sealed class Handle : IDisposable
        {
            List<Action> _unsubscribes;

            public Handle(List<Action> unsubscribes)
            {
                _unsubscribes = unsubscribes;
            }

            public void Dispose()
            {
                List<Action> unsubscribes = Interlocked.Exchange(ref _unsubscribes, null);
                if (unsubscribes != null)
                {
                    RemoveAll(unsubscribes);
                }
            }
        }
    }

    /// <summary>
    /// 事件转发:文档归属判定与 id 提取**全部**在保护区内完成。任何访问器抛出(对象已失效、参数为空……)
    /// 都只把该类别标为观测失败 —— 绝不冒泡进 Rhino 的事件分发,也绝不静默丢掉(那会把真实变更报成 0)。
    /// </summary>
    public static class EffectEventForwarder
    {
        /// <param name="eventDocumentSerial">事件来源文档的运行期序号;null = 来源不可判定(按观测失败处理)。</param>
        public static void Forward(
            EffectObservation sink, string kind, uint targetDocumentSerial,
            Func<uint?> eventDocumentSerial, Func<Guid> objectId, Action<EffectObservation, Guid> record)
        {
            try
            {
                uint? serial = eventDocumentSerial();
                if (serial == null)
                {
                    sink.Failed(kind);
                    return;
                }
                if (serial.Value != targetDocumentSerial)
                {
                    return;
                }
                record(sink, objectId());
            }
            catch
            {
                sink.Failed(kind);
            }
        }
    }
}
