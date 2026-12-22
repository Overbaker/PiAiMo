// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using AiMo.Common.Execution;
using Rhino;
using Rhino.DocObjects;

namespace AiMo.Rhino.Pipeline
{
    /// <summary>
    /// <see cref="IDocumentEffectSource"/> 真机适配器:订阅 RhinoDoc 的**静态、跨文档**对象事件,
    /// 只转发目标文档(按 <see cref="RhinoDoc.RuntimeSerialNumber"/>)上的事件。
    ///
    /// 事件参数的一切访问(来源文档、对象 id)都经 <see cref="EffectEventForwarder"/> 在保护区内完成:
    /// 访问器抛出只把该类别标为观测失败,绝不冒泡进 Rhino 的事件分发。
    /// 一个类别需要多个事件时(新增 = Add + Undelete),订阅是事务的(<see cref="EffectSubscription"/>):
    /// 后一个挂不上就把前一个摘掉再失败,不留半个订阅。
    /// </summary>
    sealed class RhinoDocEffectSource : IDocumentEffectSource
    {
        readonly uint _documentSerial;

        public RhinoDocEffectSource(RhinoDoc doc)
        {
            if (doc == null)
            {
                throw new ArgumentNullException(nameof(doc));
            }
            _documentSerial = doc.RuntimeSerialNumber;
        }

        public IDisposable Subscribe(string kind, EffectObservation sink)
        {
            switch (kind)
            {
                case ObservedEffectKinds.ObjectAdd:
                {
                    EventHandler<RhinoObjectEventArgs> added = (_, e) => Forward(sink, kind,
                        () => e.TheObject.Document?.RuntimeSerialNumber, () => e.ObjectId, (s, id) => s.Added(id));
                    EventHandler<RhinoObjectEventArgs> undeleted = (_, e) => Forward(sink, kind,
                        () => e.TheObject.Document?.RuntimeSerialNumber, () => e.ObjectId, (s, id) => s.Undeleted(id));
                    return EffectSubscription.Transactional(
                        (() => RhinoDoc.AddRhinoObject += added, () => RhinoDoc.AddRhinoObject -= added),
                        (() => RhinoDoc.UndeleteRhinoObject += undeleted, () => RhinoDoc.UndeleteRhinoObject -= undeleted));
                }
                case ObservedEffectKinds.ObjectDelete:
                {
                    EventHandler<RhinoObjectEventArgs> deleted = (_, e) => Forward(sink, kind,
                        () => e.TheObject.Document?.RuntimeSerialNumber, () => e.ObjectId, (s, id) => s.Deleted(id));
                    return EffectSubscription.Transactional(
                        (() => RhinoDoc.DeleteRhinoObject += deleted, () => RhinoDoc.DeleteRhinoObject -= deleted));
                }
                case ObservedEffectKinds.ObjectReplace:
                {
                    EventHandler<RhinoReplaceObjectEventArgs> replaced = (_, e) => Forward(sink, kind,
                        () => e.Document?.RuntimeSerialNumber, () => e.ObjectId, (s, id) => s.Replaced(id));
                    return EffectSubscription.Transactional(
                        (() => RhinoDoc.ReplaceRhinoObject += replaced, () => RhinoDoc.ReplaceRhinoObject -= replaced));
                }
                case ObservedEffectKinds.ObjectAttributes:
                {
                    EventHandler<RhinoModifyObjectAttributesEventArgs> modified = (_, e) => Forward(sink, kind,
                        () => e.Document?.RuntimeSerialNumber, () => e.RhinoObject.Id, (s, id) => s.AttributesModified(id));
                    return EffectSubscription.Transactional(
                        (() => RhinoDoc.ModifyObjectAttributes += modified, () => RhinoDoc.ModifyObjectAttributes -= modified));
                }
                default:
                    throw new NotSupportedException($"Effect kind '{kind}' is not observed by this host.");
            }
        }

        void Forward(EffectObservation sink, string kind, Func<uint?> eventDocumentSerial, Func<Guid> objectId, Action<EffectObservation, Guid> record) =>
            EffectEventForwarder.Forward(sink, kind, _documentSerial, eventDocumentSerial, objectId, record);
    }
}
