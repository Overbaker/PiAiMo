// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Session;
using Grasshopper.Kernel;

namespace AiMo.Grasshopper.Pipeline
{
    /// <summary>
    /// 把 <see cref="GH_Document"/> 的解算态交给 <see cref="GhSolverStateClassifier"/>。
    /// 这里**只做映射**,判据在契约侧的纯函数里(sweep 11.19 那条错判据以前就藏在宿主类里,没有任何测试能红)。
    /// </summary>
    static class GhSolverStates
    {
        public static string Of(GH_Document document)
        {
            GhProcessPhase phase;
            switch (document.SolutionState)
            {
                case GH_ProcessStep.PreProcess: phase = GhProcessPhase.PreProcess; break;
                case GH_ProcessStep.Process: phase = GhProcessPhase.Process; break;
                case GH_ProcessStep.PostProcess: phase = GhProcessPhase.PostProcess; break;
                default: phase = GhProcessPhase.Aborted; break;
            }
            return GhSolverStateClassifier.Classify(phase, document.SolutionDepth);
        }

        /// <summary>
        /// 「现在能不能改这份文档」的宿主侧唯一入口(sweep 11.19)。从未解算过(<c>PreProcess</c> 且深度 0)
        /// 视同空闲;深度大于 0 一律视为解算中 —— 包括 <c>PostProcess</c> 阶段仍在跑结束回调的那一段,
        /// 分类器把它报成 <c>Idle</c>(自述口径),而改文档必须等整个解算栈退出。
        /// 以前这两条判据在三个调用点各抄一份。
        /// </summary>
        public static bool CanMutateNow(GH_Document document) =>
            document.SolutionDepth <= 0 && GhSolverStateClassifier.CanMutateNow(Of(document));
    }
}
