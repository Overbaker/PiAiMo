// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Router;

namespace AiMo.Common.Session
{
    /// <summary>
    /// Grasshopper 文档解算的四个阶段，与 <c>Grasshopper.Kernel.GH_ProcessStep</c> 逐名对应。
    /// 用自己的枚举而不是直接引 Grasshopper：分类规则要在没有 Grasshopper 的测试工程里验。
    /// </summary>
    public enum GhProcessPhase
    {
        PreProcess = 0,
        Process = 1,
        PostProcess = 2,
        Aborted = 3,
    }

    /// <summary>
    /// 「改动文档前它空不空闲」的唯一判据（sweep 11.19）。
    ///
    /// 旧写法只认 <c>PostProcess</c> / <c>Aborted</c> 为空闲，于是一份**从未解算过**的新文档
    /// （<c>PreProcess</c> 且深度 0）被送进「等本次解算结束」的排队路径，等一次根本不会来的解算，
    /// 15 秒后以「目标忙」收场 —— 它不是忙，是还没开始过。
    /// 反过来，深度大于 0 的 <c>PreProcess</c> 是真的在解算，不能顺手也当空闲。
    /// </summary>
    public static class GhSolverStateClassifier
    {
        /// <summary>返回 <see cref="HostDocumentSolverState"/> 的三个常量之一。</summary>
        public static string Classify(GhProcessPhase phase, int solutionDepth)
        {
            switch (phase)
            {
                case GhProcessPhase.PostProcess:
                case GhProcessPhase.Aborted:
                    return HostDocumentSolverState.Idle;
                case GhProcessPhase.PreProcess when solutionDepth <= 0:
                    return HostDocumentSolverState.NeverSolved;
                default:
                    return HostDocumentSolverState.Solving;
            }
        }

        /// <summary>只有 <see cref="HostDocumentSolverState.Solving"/> 需要排队；其余两态都可以直接改动文档。</summary>
        public static bool CanMutateNow(string solverState) =>
            !string.Equals(solverState, HostDocumentSolverState.Solving, System.StringComparison.Ordinal);
    }
}
