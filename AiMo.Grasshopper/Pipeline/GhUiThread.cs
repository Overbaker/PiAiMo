// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Threading;
using Rhino;
using System;

namespace AiMo.Grasshopper.Pipeline
{
    /// <summary>
    /// 把 <see cref="UiDispatcher"/> 纯核绑定到宿主 UI 线程。Grasshopper 与 Rhino 共用同一 UI 线程,
    /// 故直接复用 <see cref="RhinoApp"/> 的投递与线程判定,不另建消息泵。
    /// </summary>
    static class GhUiThread
    {
        public static readonly IUiDispatcher Dispatcher = new UiDispatcher(
            action => RhinoApp.InvokeOnUiThread(action, null),
            () => !RhinoApp.InvokeRequired);
    }
}
