// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Security;
using System.Text.RegularExpressions;

namespace AiMo.Common
{
    /// <summary>
    /// Session-local gates for Launcher operations on a user's HKCU and shortcut folders.
    /// The caller supplies WindowsIdentity.GetCurrent().User.Value, never a user-name fallback.
    /// </summary>
    public static class LauncherUserMutexNames
    {
        static readonly Regex Sid = new Regex(@"\AS-1-(?:[0-9]+|0x[0-9A-Fa-f]{12})(?:-[0-9]+){1,15}\z");

        public static string SetupRequest(string? ownerSid) => ForSid("SetupRequest", ownerSid);
        public static string Shortcuts(string? ownerSid) => ForSid("Shortcuts", ownerSid);

        static string ForSid(string purpose, string? ownerSid)
        {
            if (ownerSid == null || ownerSid.Length > 184 || !Sid.IsMatch(ownerSid))
                throw new SecurityException("无法确认当前 Windows 账户的 SID，AiMo 不能处理安装请求或创建快捷方式。");
            return @"Local\AiMo.Launcher." + purpose + "." + ownerSid;
        }
    }
}
