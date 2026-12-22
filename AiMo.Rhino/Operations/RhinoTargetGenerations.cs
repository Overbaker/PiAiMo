// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Collections.Generic;

namespace AiMo.Rhino.Operations
{
    /// <summary>
    /// 每个目标文档的世代计数,从 1 起,只增不减。
    ///
    /// 用途是**乐观并发**:调用方基于世代 N 的快照生成了一批操作,若期间别人改了文档,
    /// 世代已推进,后续 mutating 操作以 <c>TargetGenerationMismatch</c> 失败而不是盲改。
    /// 只在最终 EffectSet **非空**时推进 —— 没改成什么就不该让别人的快照失效。
    /// 只活在进程内存里(与 [[RhinoDocumentIdentityMap]] 同源理由:跨进程的身份不能靠运行期序号)。
    /// </summary>
    static class RhinoTargetGenerations
    {
        static readonly object Gate = new object();
        static readonly Dictionary<uint, long> Generations = new Dictionary<uint, long>();

        public static long Current(uint runtimeSerialNumber)
        {
            lock (Gate)
            {
                return Generations.TryGetValue(runtimeSerialNumber, out long generation) ? generation : 1;
            }
        }

        public static void Advance(uint runtimeSerialNumber)
        {
            lock (Gate)
            {
                Generations[runtimeSerialNumber] =
                    (Generations.TryGetValue(runtimeSerialNumber, out long generation) ? generation : 1) + 1;
            }
        }
    }
}
