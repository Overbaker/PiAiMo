// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;

namespace AiMo.Grasshopper.Operations
{
    /// <summary>
    /// 每个 GH 画布的世代计数,从 1 起,只增不减。与 Rhino 侧 <c>RhinoTargetGenerations</c> 同构。
    ///
    /// 只在最终 EffectSet **非空**时推进 —— 没改成什么就不该让别人的快照失效。
    /// 只活在进程内存里:跨进程的身份不能靠运行期序号。
    /// </summary>
    static class GhTargetGenerations
    {
        static readonly object Gate = new object();
        static readonly Dictionary<Guid, long> Generations = new Dictionary<Guid, long>();

        public static long Current(Guid documentId)
        {
            lock (Gate)
            {
                return Generations.TryGetValue(documentId, out long generation) ? generation : 1;
            }
        }

        public static void Advance(Guid documentId)
        {
            lock (Gate)
            {
                Generations[documentId] =
                    (Generations.TryGetValue(documentId, out long generation) ? generation : 1) + 1;
            }
        }
    }
}
