// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
namespace AiMo.Common.Transport
{
    /// <summary>控制管道寻址的目标进程。</summary>
    public enum ControlTarget
    {
        Rhino = 0,
        Grasshopper = 1,

        /// <summary>
        /// 常驻 router 自己的入口(第一跳)。**独立管道,不复用宿主管道**:
        /// 两者的动词集、ACL 要求与调用方都不同,挤在一条管道上只会让宿主面动词暴露给客户端。
        /// 管道名仍从 <see cref="ControlPipeNames"/> 这个单一来源派生。
        /// </summary>
        Router = 2,
    }
}
