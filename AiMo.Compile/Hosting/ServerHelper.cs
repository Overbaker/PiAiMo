// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 宿主运行期信息(Rhino 版本 / 用户名 / AiMo 版本),脚本属性与服务端调用共用。
namespace AiMo.Compile.Hosting
{
    /// <summary>
    /// 只保留**进程级恒真**的信息。宿主版本已移出:它随每次握手而变,放在静态里会让并发调用
    /// 互相覆盖,也会让脚本属性在本次握手**之前**就快照到上一个宿主的版本。
    /// 现由 <see cref="AiMo.Compile.CompilationContext.HostVersion"/> 随调用携带。
    /// </summary>
    public static class ServerHelper
    {
        public static string CurrentAiMoVersion => Version.version;
        public static string WindowsUserName { get; } = Environment.UserName;
    }
}
