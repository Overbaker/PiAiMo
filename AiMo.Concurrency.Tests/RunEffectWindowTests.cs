// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;
using Xunit;
using AiMo.Common.Execution;
using AiMo.Rhino.Pipeline;

namespace AiMo.Concurrency.Tests
{
    /// <summary>
    /// 代码执行副作用观测窗口(aimo-continuation-integrity 4.1/4.2/4.5)。按 <c>RhinoScriptHost.RunCurrent</c>
    /// 的顺序驱动:开窗 → 脚本(可能抛出)→ 关闭或回滚 undo 记录 → 关窗。假文档代替 RhinoDoc 的静态事件。
    /// </summary>
    public class RunEffectWindowTests
    {
        /// <summary>假文档:持有对象集合,按类别分发事件;可令某类别订阅失败。</summary>
        sealed class FakeDocument : IDocumentEffectSource, IRhinoUndoRecorder
        {
            readonly Dictionary<string, List<EffectObservation>> _sinks = new Dictionary<string, List<EffectObservation>>();
            readonly HashSet<string> _refuse;
            readonly List<Guid> _addedInRecord = new List<Guid>();
            public int Unsubscribed;

            public FakeDocument(params string[] refuse) { _refuse = new HashSet<string>(refuse); }

            public IDisposable Subscribe(string kind, EffectObservation sink)
            {
                if (_refuse.Contains(kind)) throw new InvalidOperationException("cannot subscribe " + kind);
                if (!_sinks.TryGetValue(kind, out var list)) _sinks[kind] = list = new List<EffectObservation>();
                list.Add(sink);
                return new Unsubscribe(() => { list.Remove(sink); Unsubscribed++; });
            }

            public int Subscribers(string kind) => _sinks.TryGetValue(kind, out var list) ? list.Count : 0;

            public Guid Add()
            {
                Guid id = Guid.NewGuid();
                _addedInRecord.Add(id);
                Fire(ObservedEffectKinds.ObjectAdd, sink => sink.Added(id));
                return id;
            }

            public void Delete(Guid id) => Fire(ObservedEffectKinds.ObjectDelete, sink => sink.Deleted(id));

            void Fire(string kind, Action<EffectObservation> action)
            {
                if (_sinks.TryGetValue(kind, out var list)) foreach (EffectObservation sink in list.ToArray()) action(sink);
            }

            // —— undo 记录:撤销 = 对记录内新增的对象发 Delete(Rhino 撤销新增的真实形态)——
            public uint BeginRecord(string label) => 9;
            public void EndRecord(uint serial) { }
            public bool Undo()
            {
                foreach (Guid id in _addedInRecord) Delete(id);
                _addedInRecord.Clear();
                return true;
            }

            sealed class Unsubscribe : IDisposable
            {
                readonly Action _action;
                public Unsubscribe(Action action) { _action = action; }
                public void Dispose() => _action();
            }
        }

        /// <summary>RunCurrent 的形状:异常路径回滚与否由 <paramref name="rollbackOnFailure"/> 决定(UndoPerRun)。</summary>
        static EffectSet Run(FakeDocument doc, Action<FakeDocument> script, bool rollbackOnFailure, bool withUndo = true)
        {
            RunUndoScope undo = withUndo ? RunUndoScope.Begin(doc, Guid.NewGuid(), "AiMo Skill Run") : null;
            RunEffectWindow window = RunEffectWindow.Open(doc);
            try
            {
                try
                {
                    script(doc);
                    undo?.Dispose();
                }
                catch (InvalidOperationException)
                {
                    if (rollbackOnFailure) undo?.Rollback();
                    else undo?.Dispose();
                }
                return window.Close(undo);
            }
            finally
            {
                window.Dispose();
            }
        }

        [Fact]
        public void ThrowBeforeAnyDocumentAccess_AllZero_FullObjectObservation()
        {
            var doc = new FakeDocument();
            // 事故同形:反射歧义在 Main 里抛出,没碰过文档。
            EffectSet effects = Run(doc, _ => throw new InvalidOperationException("Ambiguous match found."), rollbackOnFailure: true);

            Assert.Equal(0, effects.CreatedCount);
            Assert.Equal(0, effects.DeletedCount);
            Assert.Equal(0, effects.ModifiedCount);
            Assert.Equal(ObservedEffectKinds.Objects, effects.ObservedKinds);
            Assert.DoesNotContain(effects.UnobservedKinds, kind => ObservedEffectKinds.Objects.Contains(kind));
        }

        [Fact]
        public void AddTwoThenThrow_WithoutRollback_CountsTwo_NotRolledBack()
        {
            var doc = new FakeDocument();
            Guid[] added = new Guid[2];
            EffectSet effects = Run(doc, d =>
            {
                added[0] = d.Add();
                added[1] = d.Add();
                throw new InvalidOperationException("after writing");
            }, rollbackOnFailure: false);

            Assert.Equal(2, effects.CreatedCount);
            Assert.Equal(added.OrderBy(x => x).ToArray(), effects.CreatedIds);
            Assert.False(effects.RolledBack);
            Assert.True(effects.UndoRecordComplete); // 记录已关闭:用户可一步撤销
        }

        [Fact]
        public void AddTwoThenThrow_WithRollback_RolledBackTrue_NetZero()
        {
            var doc = new FakeDocument();
            EffectSet effects = Run(doc, d =>
            {
                d.Add();
                d.Add();
                throw new InvalidOperationException("after writing");
            }, rollbackOnFailure: true);

            Assert.True(effects.RolledBack);
            // 窗口在回滚之后才关:回滚发出的删除抵消了新增。
            Assert.Equal(0, effects.CreatedCount);
            Assert.Equal(0, effects.DeletedCount);
        }

        [Fact]
        public void NoUndoScope_NotRolledBack_NoCompleteUndoRecord()
        {
            var doc = new FakeDocument();
            EffectSet effects = Run(doc, d => d.Add(), rollbackOnFailure: true, withUndo: false);

            Assert.Equal(1, effects.CreatedCount);
            Assert.False(effects.RolledBack);
            Assert.False(effects.UndoRecordComplete);
        }

        [Fact]
        public void SubscriptionFailure_ListsKindUnobserved_OthersStillObserved()
        {
            var doc = new FakeDocument(ObservedEffectKinds.ObjectDelete);
            Guid created = Guid.Empty;
            EffectSet effects = Run(doc, d => created = d.Add(), rollbackOnFailure: true);

            Assert.Contains(ObservedEffectKinds.ObjectDelete, effects.UnobservedKinds);
            Assert.DoesNotContain(ObservedEffectKinds.ObjectDelete, effects.ObservedKinds);
            Assert.Equal(new[] { created }, effects.CreatedIds);
        }

        [Fact]
        public void AllSubscriptionsFail_NoObjectKindIsReportedObserved()
        {
            var doc = new FakeDocument(ObservedEffectKinds.Objects);
            EffectSet effects = Run(doc, _ => { }, rollbackOnFailure: true);

            Assert.Empty(effects.ObservedKinds);
            foreach (string kind in ObservedEffectKinds.Objects) Assert.Contains(kind, effects.UnobservedKinds);
        }

        [Fact]
        public void CloseUnsubscribesEverything_AndLaterEventsAreNotCounted()
        {
            var doc = new FakeDocument();
            RunEffectWindow window = RunEffectWindow.Open(doc);
            foreach (string kind in ObservedEffectKinds.Objects) Assert.Equal(1, doc.Subscribers(kind));

            EffectSet first = window.Close(null);
            window.Dispose(); // 幂等
            foreach (string kind in ObservedEffectKinds.Objects) Assert.Equal(0, doc.Subscribers(kind));
            Assert.Equal(ObservedEffectKinds.Objects.Length, doc.Unsubscribed);

            doc.Add();
            Assert.Same(first, window.Close(null));
            Assert.Equal(0, first.CreatedCount);
        }

        [Fact]
        public void DisposeWithoutClose_StillUnsubscribes()
        {
            var doc = new FakeDocument();
            RunEffectWindow window = RunEffectWindow.Open(doc);
            window.Dispose();
            foreach (string kind in ObservedEffectKinds.Objects) Assert.Equal(0, doc.Subscribers(kind));
        }

        // —— review 修正:部分观测、撤销覆盖、事务订阅、访问器异常 ——

        [Fact]
        public void Counterexample_DeleteUnobserved_WithRollback_CountsUnreliable()
        {
            // 真实净值 0(两次新增都被回滚),但 Delete 没订阅上:报告会是 created 2 —— 必须标为不可信。
            var doc = new FakeDocument(ObservedEffectKinds.ObjectDelete);
            EffectSet effects = Run(doc, d =>
            {
                d.Add();
                d.Add();
                throw new InvalidOperationException("after writing");
            }, rollbackOnFailure: true);

            Assert.True(effects.RolledBack);
            Assert.Equal(2, effects.CreatedCount);
            Assert.False(effects.CountsReliable);
        }

        [Fact]
        public void Counterexample_AddUnobserved_WithRollback_CountsUnreliable()
        {
            var doc = new FakeDocument(ObservedEffectKinds.ObjectAdd);
            EffectSet effects = Run(doc, d =>
            {
                d.Add();
                throw new InvalidOperationException("after writing");
            }, rollbackOnFailure: true);

            Assert.Equal(1, effects.DeletedCount); // 只看到了回滚的删除
            Assert.False(effects.CountsReliable);
        }

        [Fact]
        public void FullObservation_IsReliable_AndAttributedToTheDocumentWindow()
        {
            EffectSet effects = Run(new FakeDocument(), d => d.Add(), rollbackOnFailure: true);
            Assert.True(effects.CountsReliable);
            Assert.Equal(EffectAttributions.DocumentWindow, effects.Attribution);
        }

        [Fact]
        public void WritesAfterTheUndoRecordSettles_MakeUndoRecordIncomplete()
        {
            var doc = new FakeDocument();
            RunUndoScope undo = RunUndoScope.Begin(doc, Guid.NewGuid(), "AiMo Skill Run");
            RunEffectWindow window = RunEffectWindow.Open(doc);
            doc.Add();
            undo.Dispose();
            window.UndoSettled();
            doc.Add(); // 清理阶段(目标清除 / 程序集释放)里的写入:不在 undo 记录里
            EffectSet effects = window.Close(undo);

            Assert.Equal(2, effects.CreatedCount);
            Assert.False(effects.UndoRecordComplete);
        }

        [Fact]
        public void TransactionalSubscription_SecondStepFails_FirstHandlerIsRemoved()
        {
            var handlers = new List<string>();
            Assert.Throws<InvalidOperationException>(() => EffectSubscription.Transactional(
                (() => handlers.Add("add"), () => handlers.Remove("add")),
                (() => throw new InvalidOperationException("undelete refused"), () => handlers.Remove("undelete"))));
            Assert.Empty(handlers);
        }

        [Fact]
        public void TransactionalSubscription_DisposeRemovesAllOnce()
        {
            var handlers = new List<string>();
            int removals = 0;
            IDisposable subscription = EffectSubscription.Transactional(
                (() => handlers.Add("add"), () => { handlers.Remove("add"); removals++; }),
                (() => handlers.Add("undelete"), () => { handlers.Remove("undelete"); removals++; }));
            Assert.Equal(2, handlers.Count);
            subscription.Dispose();
            subscription.Dispose();
            Assert.Empty(handlers);
            Assert.Equal(2, removals);
        }

        [Fact]
        public void ThrowingAccessors_MarkTheKindUnobserved()
        {
            const uint target = 7;
            var observation = new EffectObservation();
            foreach (string kind in ObservedEffectKinds.Objects) observation.Observing(kind);

            // 来源文档访问器抛出(例如 e.TheObject 为空)
            EffectEventForwarder.Forward(observation, ObservedEffectKinds.ObjectAdd, target,
                () => throw new NullReferenceException(), () => Guid.NewGuid(), (s, id) => s.Added(id));
            // id 访问器抛出
            EffectEventForwarder.Forward(observation, ObservedEffectKinds.ObjectAttributes, target,
                () => target, () => throw new ObjectDisposedException("RhinoObject"), (s, id) => s.AttributesModified(id));
            // 来源不可判定
            EffectEventForwarder.Forward(observation, ObservedEffectKinds.ObjectReplace, target,
                () => null, () => Guid.NewGuid(), (s, id) => s.Replaced(id));
            // 别的文档:忽略,不算失败
            EffectEventForwarder.Forward(observation, ObservedEffectKinds.ObjectDelete, target,
                () => target + 1, () => Guid.NewGuid(), (s, id) => s.Deleted(id));

            EffectSet effects = observation.Stop(false, true);
            Assert.Equal(new[] { ObservedEffectKinds.ObjectDelete }, effects.ObservedKinds);
            Assert.Contains(ObservedEffectKinds.ObjectAdd, effects.UnobservedKinds);
            Assert.Contains(ObservedEffectKinds.ObjectAttributes, effects.UnobservedKinds);
            Assert.Contains(ObservedEffectKinds.ObjectReplace, effects.UnobservedKinds);
            Assert.Equal(0, effects.DeletedCount);
            Assert.False(effects.CountsReliable);
        }

        [Fact]
        public void ForwarderRecordsTargetDocumentEvents()
        {
            var observation = new EffectObservation();
            observation.Observing(ObservedEffectKinds.ObjectAdd);
            Guid id = Guid.NewGuid();
            EffectEventForwarder.Forward(observation, ObservedEffectKinds.ObjectAdd, 3, () => 3u, () => id, (s, g) => s.Added(g));
            Assert.Equal(new[] { id }, observation.Stop(false, true).CreatedIds);
        }
    }
}
