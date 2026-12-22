// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Rhino.Pipeline
{
    /// <summary>命令回调的处置结论。</summary>
    public enum CommandCallbackAdmission
    {
        /// <summary>本次回调就是某个 skill run 的那次执行:认领,回填结果与报告。</summary>
        Claimed,

        /// <summary>无 run 在飞,且回调落在最后一次被认领过的目标文档上:交互式(LinkSelect)重跑,不产报告。</summary>
        InteractiveRerun,

        /// <summary>不予执行。</summary>
        Rejected,
    }

    /// <summary>
    /// 命令回调的准入规则(task 8.1b)。skill run 的执行与 LinkSelect 的交互重跑**共用同一个 Rhino 命令**,
    /// 回调本身分不出自己是谁触发的 —— 判据必须显式写在一处,否则每个调用点都会各自猜。
    ///
    /// 三条规则,都是 fail-closed:
    /// ① 被武装且文档相符 → 认领(见 <see cref="RunCommandArming"/>);
    /// ② run 在飞但不是它 → 拒绝(交互重跑会把共享脚本实例重定向到别的文档、清预览、跑一遍 Main,污染在飞 run);
    /// ③ 无 run 在飞 → 只许在**最后一次被认领过的目标文档**上重跑。这条堵的是:命令虽是 Hidden,仍可被键入或
    ///    被别的插件调起 —— 用户切到另一个文档敲一下,上一个 AI 脚本就会在那个文档上重跑且不经任何目标校验。
    /// 纯逻辑、无 RhinoCommon 依赖,可 source-link 进 net8 测试工程。
    /// </summary>
    public static class CommandCallbackPolicy
    {
        /// <param name="runInFlight">当前是否有 skill run 在飞。</param>
        /// <param name="claimedRun">本次回调是否已认领了那个在飞 run(武装窗口 + 文档相符)。</param>
        /// <param name="callbackDocument">回调所在文档的运行期序号;0 = 未知。</param>
        /// <param name="lastClaimedDocument">最后一次被认领的目标文档运行期序号;0 = 尚无。</param>
        public static CommandCallbackAdmission Decide(
            bool runInFlight, bool claimedRun, uint callbackDocument, uint lastClaimedDocument)
        {
            if (claimedRun)
            {
                return CommandCallbackAdmission.Claimed;
            }
            if (runInFlight)
            {
                return CommandCallbackAdmission.Rejected;
            }
            return callbackDocument != 0 && callbackDocument == lastClaimedDocument
                ? CommandCallbackAdmission.InteractiveRerun
                : CommandCallbackAdmission.Rejected;
        }
    }
}
