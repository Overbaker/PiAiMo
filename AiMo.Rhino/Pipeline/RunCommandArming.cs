// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Threading;

namespace AiMo.Rhino.Pipeline
{
    /// <summary>
    /// 命令回调的「武装」闩(task 8.1b)。skill run 的执行是靠触发一个 Rhino 命令完成的,而**同一个命令**
    /// 也会被 LinkSelect 的交互式重跑触发 —— 回调本身分不出自己是谁触发的。
    ///
    /// 旧做法只凭「本 run 还没执行过」就认领回调:一个在飞的交互重跑因此能抢走本 run 的回调,
    /// 用**它自己的**文档跑脚本、把结果回填进来,而 run 会拿着别的文档上的执行结果报成功。
    /// 更糟的是目标注入发生在认领**之后**,所以认领时根本还没有"本 run 的目标"可比。
    ///
    /// 改为:执行侧在 `ExecuteCommand(targetDoc)` 前后开一个**尽可能窄的窗口**,并记下期望的文档运行期序号;
    /// 只有落在窗口内、且文档相符的回调才被认领,认领即关窗(恰一次)。窗口外的回调一律只能是交互重跑。
    /// 用运行期序号而非引用比较:同一文档在不同调用里可能是不同包装实例(与 [[RhinoDocumentIdentityMap]] 同源理由)。
    ///
    /// 纯逻辑、无 RhinoCommon 依赖,可 source-link 进 net8 测试工程。
    /// </summary>
    public sealed class RunCommandArming
    {
        // long 而非 uint:net48 的 Interlocked 没有 uint 重载。0 = 未武装(序号 0 不是合法文档)。
        long armedDocumentSerialNumber;

        public bool IsArmed => Interlocked.Read(ref armedDocumentSerialNumber) != 0;

        /// <summary>开窗:声明「接下来那次命令回调应当来自这个文档」。</summary>
        public void Arm(uint runtimeSerialNumber)
        {
            if (runtimeSerialNumber == 0)
            {
                // 0 会变成"未武装",于是任何回调都进不来 —— 与"武装"的意图正好相反,必须显式拒绝。
                throw new ArgumentOutOfRangeException(
                    nameof(runtimeSerialNumber), "Cannot arm the command callback without a target document.");
            }
            Interlocked.Exchange(ref armedDocumentSerialNumber, runtimeSerialNumber);
        }

        /// <summary>关窗。命令返回后必须调用(即使命令失败),此后一切回调都只能是交互重跑。</summary>
        public void Disarm()
        {
            Interlocked.Exchange(ref armedDocumentSerialNumber, 0);
        }

        /// <summary>
        /// 认领本次回调:仅当处于武装态**且**文档相符时成功,且恰一次(成功即关窗)。
        /// 未武装/文档不符/序号为 0 一律失败 —— 失败即"这不是本 run 的执行"。
        /// </summary>
        public bool TryClaim(uint runtimeSerialNumber)
        {
            if (runtimeSerialNumber == 0)
            {
                return false;
            }
            return Interlocked.CompareExchange(ref armedDocumentSerialNumber, 0, runtimeSerialNumber)
                == runtimeSerialNumber;
        }
    }
}
