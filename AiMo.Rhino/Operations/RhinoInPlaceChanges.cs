// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using Rhino;
using Rhino.DocObjects.Tables;
using System.Collections.Generic;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// 每个目标文档的**原地变更**计数 —— 改了文档持久状态但不增删任何对象 id 的那类修改。
    ///
    /// 存在的理由:<c>EffectSet</c> 比的是对象 id 集合,所以只改属性、UserString 或图层属性时它恒为空。
    /// 咽喉点若只看 EffectSet,这类修改的世代就永不推进,于是两个 run 拿同一个 <c>expectedGeneration</c>
    /// 先后写同一批属性,后者静默覆盖前者,而双方都收到成功。
    ///
    /// **永久订阅、只加不减**:在 <c>BeginInPlaceTracking</c> 里订阅、<c>HasInPlaceChanges</c> 里退订
    /// 看着更干净,但那要求两者严格配对 —— 中间任何一条异常路径漏掉退订,处理器就会越积越多。
    /// 记一个单调计数、两端各读一次,没有配对可漏。
    /// </summary>
    static class RhinoInPlaceChanges
    {
        static readonly object Gate = new object();
        static readonly Dictionary<uint, long> Counters = new Dictionary<uint, long>();

        static RhinoInPlaceChanges()
        {
            // 对象属性(含 UserString —— 它就挂在 ObjectAttributes 上,经 ModifyAttributes 写入)。
            RhinoDoc.ModifyObjectAttributes += (_, e) => Bump(e.Document);

            // 图层:只认真正改了持久状态的那几种。`Sorted` 只是显示次序,`Current` 只是"当前在哪一层"
            // (它由标 ReadOnly 的 get_or_set_current_layer 改,根本不走这条跟踪路径)——
            // 把这两种算进去,等于让一次排序就作废所有调用方手里的世代。
            RhinoDoc.LayerTableEvent += (_, e) =>
            {
                if (e.EventType == LayerTableEventType.Sorted || e.EventType == LayerTableEventType.Current) return;
                Bump(e.Document);
            };

            // ⚠ **刻意不按 `RhinoDoc.UndoActive` / `RedoActive` 过滤**。
            // 乍看该滤掉回滚自己引发的事件,但 `undo` 与 `redo` 本身就是注册为 Mutating 的算子
            // (AutomationHistoryViewportOperations.cs:151,155),它们的全部作用就是经 undo 栈改文档。
            // 一旦按 UndoActive 过滤,这两条算子改掉的属性就恰好变成不可见 ——
            // 文档变了而世代不变,那是比"多推进一次"危险得多的方向。
        }

        /// <summary>当前计数。首次访问触发静态构造,也就是完成订阅。</summary>
        public static long Current(uint runtimeSerialNumber)
        {
            lock (Gate)
            {
                return Counters.TryGetValue(runtimeSerialNumber, out long count) ? count : 0;
            }
        }

        static void Bump(RhinoDoc document)
        {
            if (document == null) return;
            lock (Gate)
            {
                uint serial = document.RuntimeSerialNumber;
                Counters[serial] = (Counters.TryGetValue(serial, out long count) ? count : 0) + 1;
            }
        }
    }
}
