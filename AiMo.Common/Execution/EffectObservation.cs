// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;
using System.Linq;

namespace AiMo.Common.Execution
{
    /// <summary>
    /// 代码执行副作用观测的类别名(<see cref="EffectSet.ObservedKinds"/> / <see cref="EffectSet.UnobservedKinds"/> 的取值)。
    /// 线上稳定字符串;任一对象类别未观测时报告的 CountsReliable 为 false。
    /// </summary>
    public static class ObservedEffectKinds
    {
        /// <summary>对象新增(RhinoDoc.AddRhinoObject / UndeleteRhinoObject)。</summary>
        public const string ObjectAdd = "objects.add";

        /// <summary>对象删除(RhinoDoc.DeleteRhinoObject)。</summary>
        public const string ObjectDelete = "objects.delete";

        /// <summary>对象几何替换(RhinoDoc.ReplaceRhinoObject)。</summary>
        public const string ObjectReplace = "objects.replace";

        /// <summary>对象属性修改(RhinoDoc.ModifyObjectAttributes)。</summary>
        public const string ObjectAttributes = "objects.attributes";

        /// <summary>图层表变化。今天不订阅,恒列为未观测。</summary>
        public const string Layers = "layers";

        /// <summary>视图 / 视口变化。今天不订阅,恒列为未观测。</summary>
        public const string Views = "views";

        /// <summary>对象类别:四者齐备才算「完整对象观测」。</summary>
        public static readonly string[] Objects = { ObjectAdd, ObjectDelete, ObjectReplace, ObjectAttributes };
    }

    /// <summary><see cref="EffectSet.Attribution"/> 的取值。</summary>
    public static class EffectAttributions
    {
        /// <summary>执行窗口内目标文档的全部变化;可能包含同时发生的用户/插件编辑,不是执行出处。</summary>
        public const string DocumentWindow = "document_window";
    }

    /// <summary>
    /// 一次代码执行窗口内的文档副作用累加器(aimo-continuation-integrity D4)。
    ///
    /// 纯逻辑、无 RhinoCommon 依赖:宿主适配器把 RhinoDoc 的对象事件翻译成 <see cref="Added"/> 等调用,
    /// 这里只负责「净效果」记账与报告形状,因而可以在 Linux 上单测。
    ///
    /// 记账按**净效果**:Rhino 的 Replace 会紧接着发 Delete + Add(撤销期间是 Delete + Undelete),
    /// 同一 id 先删后加即是「修改」而不是「删一个、建一个」;窗口内新建又删除的对象净为零
    /// (回滚一次新增正是这条路径)。
    ///
    /// 保守性:某类别若没订阅上或处理器失败,就列入未观测,且 <see cref="EffectSet.CountsReliable"/>=false ——
    /// 漏掉成对事件的一边后,计数既不是事实也不是下界。
    /// 归属:记的是窗口内**目标文档**的变化(<see cref="EffectAttributions.DocumentWindow"/>),同时发生的用户/插件编辑也会计入。
    /// 线程:事件可能来自非 UI 线程(脚本自开线程写文档),全部方法加锁;每次事件是 O(1) 的哈希操作。
    /// </summary>
    public sealed class EffectObservation
    {
        /// <summary>每类 id 列表的条数上限;超过则保留前 N 条并标记截断,计数仍精确。</summary>
        public const int IdListCap = 200;

        readonly object _gate = new object();
        readonly HashSet<Guid> _created = new HashSet<Guid>();
        readonly HashSet<Guid> _deleted = new HashSet<Guid>();
        readonly HashSet<Guid> _modified = new HashSet<Guid>();
        readonly List<string> _observed = new List<string>();
        readonly List<string> _unobserved = new List<string>();
        bool _stopped;
        bool _undoSettled;
        bool _changedAfterUndoSettled;

        /// <summary>该类别已订阅,整个窗口内都在观测(除非后续 <see cref="Failed"/>)。</summary>
        public void Observing(string kind)
        {
            lock (_gate)
            {
                if (_stopped || _observed.Contains(kind) || _unobserved.Contains(kind)) return;
                _observed.Add(kind);
            }
        }

        /// <summary>该类别未被观测(没有订阅、或订阅失败)。一旦未观测,本窗口内不再回到已观测。</summary>
        public void Unobserved(string kind)
        {
            lock (_gate)
            {
                if (_stopped) return;
                _observed.Remove(kind);
                if (!_unobserved.Contains(kind)) _unobserved.Add(kind);
            }
        }

        /// <summary>该类别的事件处理失败:此后它的计数不可信,改列未观测。</summary>
        public void Failed(string kind) => Unobserved(kind);

        public bool IsStopped
        {
            get { lock (_gate) { return _stopped; } }
        }

        /// <summary>
        /// undo 记录已定局(关闭或回滚完成)。此后再观测到的任何对象变更都不在那条记录里,
        /// 报告的 UndoRecordComplete 因而为 false —— 「一步撤销」不得声称覆盖记录关闭之后的写入。
        /// </summary>
        public void UndoSettled()
        {
            lock (_gate)
            {
                if (!_stopped) _undoSettled = true;
            }
        }

        void Touch()
        {
            if (_undoSettled) _changedAfterUndoSettled = true;
        }

        /// <summary>对象加入文档。先删后加同一 id(Replace 的第二步)记为修改。</summary>
        public void Added(Guid id)
        {
            lock (_gate)
            {
                if (_stopped) return;
                Touch();
                if (_deleted.Remove(id))
                {
                    _modified.Add(id);
                    return;
                }
                _created.Add(id);
            }
        }

        /// <summary>对象被恢复(撤销一次删除,或撤销期间 Replace 的第二步)。只抵消删除,不算修改。</summary>
        public void Undeleted(Guid id)
        {
            lock (_gate)
            {
                if (_stopped) return;
                Touch();
                if (!_deleted.Remove(id)) _created.Add(id);
            }
        }

        /// <summary>对象被删除。窗口内新建的对象再删除,净效果为零。</summary>
        public void Deleted(Guid id)
        {
            lock (_gate)
            {
                if (_stopped) return;
                Touch();
                if (_created.Remove(id))
                {
                    _modified.Remove(id);
                    return;
                }
                _deleted.Add(id);
            }
        }

        /// <summary>对象几何被替换(同 id)。</summary>
        public void Replaced(Guid id) => Modified(id);

        /// <summary>对象属性被修改(同 id)。</summary>
        public void AttributesModified(Guid id) => Modified(id);

        void Modified(Guid id)
        {
            lock (_gate)
            {
                if (_stopped) return;
                Touch();
                _modified.Add(id);
            }
        }

        /// <summary>
        /// 结束观测并冻结报告:此后的事件一律忽略。在回滚/清理**之后**调用,回滚引发的事件才会计入净效果。
        /// 未声明为观测或未观测的已知类别(图层、视图)一律补为未观测。
        /// </summary>
        public EffectSet Stop(bool rolledBack, bool undoRecordComplete)
        {
            lock (_gate)
            {
                _stopped = true;
                foreach (string kind in ObservedEffectKinds.Objects.Concat(new[] { ObservedEffectKinds.Layers, ObservedEffectKinds.Views }))
                {
                    if (!_observed.Contains(kind) && !_unobserved.Contains(kind)) _unobserved.Add(kind);
                }

                // 修改只报「既有对象」:窗口内新建的属于 created,最终删掉的属于 deleted。
                var modified = new List<Guid>();
                foreach (Guid id in _modified)
                {
                    if (!_created.Contains(id) && !_deleted.Contains(id)) modified.Add(id);
                }

                var effects = new EffectSet
                {
                    CreatedCount = _created.Count,
                    DeletedCount = _deleted.Count,
                    ModifiedCount = modified.Count,
                    CreatedIdsTruncated = _created.Count > IdListCap,
                    DeletedIdsTruncated = _deleted.Count > IdListCap,
                    ModifiedIdsTruncated = modified.Count > IdListCap,
                    CreatedIds = Bounded(_created),
                    DeletedIds = Bounded(_deleted),
                    ModifiedIds = Bounded(modified),
                    RolledBack = rolledBack,
                    UndoRecordComplete = undoRecordComplete && !_changedAfterUndoSettled,
                    ObservedKinds = _observed.ToArray(),
                    UnobservedKinds = _unobserved.ToArray(),
                    // 净记账依赖成对事件:漏观测任一对象类别,计数就不再可信(连下界都不是)。
                    CountsReliable = ObservedEffectKinds.Objects.All(kind => _observed.Contains(kind)),
                    Attribution = EffectAttributions.DocumentWindow,
                };
                return effects;
            }
        }

        /// <summary>id 按序数排序后取前 <see cref="IdListCap"/> 条,同一变更每次产出同一份报告。</summary>
        static Guid[] Bounded(IEnumerable<Guid> ids)
        {
            var sorted = new List<Guid>(ids);
            sorted.Sort();
            return sorted.Count > IdListCap ? sorted.GetRange(0, IdListCap).ToArray() : sorted.ToArray();
        }
    }
}
