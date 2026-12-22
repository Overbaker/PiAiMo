// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Security.Cryptography;
using System.Text;

namespace AiMo.Common.Transport
{
    /// <summary>
    /// 控制管道名与 per-user 作用域算法的**唯一来源**。UserScope = MD5(UserName) 前 4 字节的小写 hex,
    /// 与历史实现逐字节一致。
    ///
    /// ⚠️ 「唯一来源」是就**算法**说的,不是就代码说的:Python 参考客户端**自己复算了整个作用域**
    /// (不只是拼 <c>\\.\pipe\</c> 前缀) —— 它必须能在没被告知端点的情况下自行找到 router。
    /// 两份实现因此可能漂移,由跨语言等价的守卫测试盯住,而不是靠这句注释。
    ///
    /// **v3 起没有"按用户作用域的宿主端点"了。** 旧名 <c>AimoPipe_Control_{scope}</c> 下多个 Rhino 进程
    /// 监听同一个名字,Windows 把连接交给任意一个 —— 不报错、不确定、事后无从分辨。那是本轮要消除的行为,
    /// 因此这里**不再提供**构造它的方法:留着一个能拼出旧名的函数,等于留一条随机落点的后门。
    /// 宿主端点一律 <see cref="ForInstance"/>;Router 自身的端点是单实例的,用 <see cref="Router"/>。
    /// </summary>
    public static class ControlPipeNames
    {
        /// <summary>Router 的第一跳端点。每用户恰好一个 router,故它不需要实例后缀。</summary>
        public static string Router(string? userName)
        {
            return "AimoPipe_Router_" + ComputeUserScope(userName);
        }

        public static string Capture(string? userName) => "AimoPipe_Capture_" + ComputeUserScope(userName);

        public static string RouterForCurrentUser() => Router(Environment.UserName);

        /// <summary>实例作用域的宿主控制端点名。</summary>
        public static string ForInstance(ControlTarget target, string? userName, Guid hostInstanceId)
        {
            return ForInstanceShort(target, userName, ShortId.Of(hostInstanceId));
        }

        /// <summary>
        /// 用 handle 内嵌的 8 位身份构造实例端点。管道名在线上本来就只携带这 8 位，
        /// 因而不应伪造一个完整 Guid 再调用 <see cref="ForInstance"/>；完整身份由宿主在 resume 时复核。
        /// </summary>
        public static string ForInstanceShort(ControlTarget target, string? userName, string hostInstanceShort)
        {
            if (!ShortId.IsValid(hostInstanceShort))
            {
                throw new ArgumentException("An instance endpoint requires 8 lowercase hex digits.", nameof(hostInstanceShort));
            }
            return InstancePrefix(target, userName) + hostInstanceShort;
        }

        /// <summary>本进程的宿主控制端点名。Rhino 插件与 GH 插件各调一次,共享同一个进程身份。</summary>
        public static string ForCurrentProcess(ControlTarget target)
        {
            return ForInstance(target, Environment.UserName, HostInstanceIdentity.Current);
        }

        /// <summary>实例端点名的公共前缀,供发现时按前缀筛选管道目录。</summary>
        public static string InstancePrefix(ControlTarget target, string? userName)
        {
            return HostBaseName(target) + ComputeUserScope(userName) + "_";
        }

        public static string InstancePrefixForCurrentUser(ControlTarget target) =>
            InstancePrefix(target, Environment.UserName);

        /// <summary>
        /// 从一个实例端点名里取回短身份。名字不匹配该 target 的前缀、或后缀不是 8 位小写 hex 时返回 false ——
        /// 管道目录里什么都可能有(实测 723 条里 507 条名字含非法文件名字符),拿不准的一律不当作 AiMo 实例。
        /// </summary>
        public static bool TryParseInstance(
            ControlTarget target, string? userName, string? pipeName, out string hostInstanceShort)
        {
            hostInstanceShort = "";
            if (pipeName == null) return false;

            string prefix = InstancePrefix(target, userName);
            if (!pipeName.StartsWith(prefix, StringComparison.Ordinal)) return false;

            string suffix = pipeName.Substring(prefix.Length);
            if (!ShortId.IsValid(suffix)) return false;

            hostInstanceShort = suffix;
            return true;
        }

        public static string ComputeUserScope(string? userName)
        {
            string name = userName ?? "default";
            using (MD5 md5 = MD5.Create())
            {
                byte[] hash = md5.ComputeHash(Encoding.UTF8.GetBytes(name));
                return BitConverter.ToString(hash, 0, 4).Replace("-", "").ToLowerInvariant();
            }
        }

        static string HostBaseName(ControlTarget target)
        {
            switch (target)
            {
                case ControlTarget.Rhino: return "AimoPipe_Control_";
                case ControlTarget.Grasshopper: return "AimoPipe_GH_Control_";
                default: throw new ArgumentOutOfRangeException(nameof(target), target, "Not a host target.");
            }
        }
    }
}
