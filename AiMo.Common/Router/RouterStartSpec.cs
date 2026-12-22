// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Collections.Generic;

namespace AiMo.Common.Router
{
    /// <summary>
    /// 起一个 router 子进程需要的全部参数。**纯描述，不起进程** ——
    /// 因此「命令行到底长什么样」可以在没有 Windows 的机器上被真正测到，
    /// 而不是只能靠真机跑一遍再肉眼看。
    ///
    /// 退役前那版启动器还会传 <c>--remote-endpoint</c> 与 <c>AIMO_ROUTER_TOKEN</c>，
    /// 两者随远程承载一起删除。这里不留它们的位置：留着就会有人以为还能填。
    /// </summary>
    public static class RouterStartSpec
    {
        /// <summary>router 用它把自己的寿命绑在拉起它的那个进程上。</summary>
        public const string OwnerPidOption = "--owner-pid";
        public const string OwnerControlOption = "--stdio-control";
        public const string ShutdownCommand = "AIMO_ROUTER_OWNER_V1 shutdown";

        /// <summary>Managed startup additionally owns the child's inherited stdin control stream.</summary>
        public static IReadOnlyList<string> ManagedArguments(int ownerProcessId)
        {
            IReadOnlyList<string> arguments = Arguments(ownerProcessId);
            return new[] { arguments[0], arguments[1], OwnerControlOption };
        }

        /// <summary>
        /// 命令行参数。**owner 必须是监督者自己的进程号，不能是宿主（Rhino/GH）的**。
        ///
        /// router 是每用户单例、由多个宿主共享，而 owner-pid 只认单个进程：
        /// 传宿主 pid 的话，第一个退出的宿主会带走第二个仍在使用的 router。
        /// 监督者是用户主动打开的会话入口，关掉它就该收摊，语义正好对上。
        ///
        /// 返回的是**参数列表而不是拼好的字符串**：交给 <c>ProcessStartInfo.ArgumentList</c>，
        /// 路径里的空格、引号由框架转义。自己拼字符串是注入面，而 AiMo 的安装路径
        /// 恰恰常含空格。
        /// </summary>
        public static IReadOnlyList<string> Arguments(int ownerProcessId)
        {
            if (ownerProcessId <= 0)
            {
                throw new ArgumentOutOfRangeException(
                    nameof(ownerProcessId), ownerProcessId, "owner pid 必须为正 —— 0 会被 router 当作「没人看护」。");
            }
            return new[] { OwnerPidOption, ownerProcessId.ToString(System.Globalization.CultureInfo.InvariantCulture) };
        }
    }
}
