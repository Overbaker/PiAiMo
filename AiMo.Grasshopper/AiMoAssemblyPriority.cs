// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Grasshopper.Pipeline;
using Grasshopper.Kernel;

namespace AiMo.Grasshopper
{
    /// <summary>
    /// 在组件加载前启动 GH 会话宿主，避免控制管道依赖首个组件注册。
    /// </summary>
    public class AiMoAssemblyPriority : GH_AssemblyPriority
    {
        public override GH_LoadingInstruction PriorityLoad()
        {
            // 🔴 这一行是「加载 != 注册」那处缺陷的修复点：登记必须发生在**插件加载**时，
            // 而不是首次执行本插件算子时。实测过：少了它，GH 插件已加载而 describe_capabilities
            // 仍只报 Rhino 的 44 条，跑一条 GH 算子后才变 76。
            Operations.GhOperations.RegisterCapabilities();
            try
            {
                GhDocumentAssociations.Start();
                GhReferenceMonitor.Start();
                SessionHost.Instance.EnsureStarted();
                // 这里曾经还起一个 DocumentControllerBootstrapper，在每个 idle tick 往每份没有 AiMoGH 的文档里
                // 插一个「系统状态电池」。2026-09-03 退役：画布上的 AiMoGH 只由人放、或由会话在执行代码 lane
                // 时按需创建（`SessionHost.CreateWorkComponentInDocument`）。
            }
            catch
            {
                // 端点起不来 ⇒ 本 lane 的算子**调不动**。必须撤回登记，否则
                // describe_capabilities（它经 **Rhino** 的通道回答）会列出一批调不动的 GH 算子 ——
                // 那比「看不见」更坏：调用方会照着它去调，然后在第二跳失败。
                // Rhino 侧没有对称的窗口：它的 describe 也走自己的管道，端点死了就没人问得到。
                AiMo.Common.Operations.CapabilityRegistry.Unregister(AiMo.Common.Router.HostLaneNames.Grasshopper);
                throw;
            }
            return GH_LoadingInstruction.Proceed;
        }
    }
}
