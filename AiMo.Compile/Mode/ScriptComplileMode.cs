// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 运行模式定义（ScriptComplileMode）
// 评价: 类型清晰
// 建议: 可补充枚举说明与使用场景
namespace AiMo.Compile.Mode
{
    public enum ScriptComplileMode
    {
        /// <summary>
        /// 继承 CSharpScriptInstance 的 dll
        /// </summary>
        RhinoScript = 1,
        /// <summary>
        /// 继承 GHCSharpScriptInstance 的 dll
        /// </summary>
        GrasshopperScript = 2,
        /// <summary>
        /// 不继承任何 AiMoCore 的类，但是要求 必须有命名空间和Public的class和method
        /// </summary>
        ExternalAssemblies = 3,
        /// <summary>
        /// 还未设定
        /// </summary>
        Unset = 0,
    }
}
