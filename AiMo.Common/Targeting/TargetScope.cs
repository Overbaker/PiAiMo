// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Common.Targeting
{
    /// <summary>
    /// 一次会话/执行作用的目标层级。typed operation 与 code lane 需要的粒度不同:
    /// GH 的画布级操作(建文档、列组件、连线)**不需要**也不该依赖一个 AiMoGH 组件存在,
    /// 而 GhCode 必须落在某个具体组件上。把它显式化,避免会话创建时无条件去解析/自建组件。
    /// </summary>
    public enum TargetScope
    {
        /// <summary>宿主级:尚无文档(如 gh_create_document)。</summary>
        Host = 0,

        /// <summary>某个 Rhino 文档。</summary>
        RhinoDocument = 1,

        /// <summary>某个 Grasshopper 文档(画布),不绑定具体组件。</summary>
        GhDocument = 2,

        /// <summary>某个 AiMoGH 组件实例。</summary>
        GhComponent = 3,
    }
}
