// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.IO;

namespace AiMo.Compile.Connect
{
    /// <summary>
    /// 控制管道的存在性探测。
    ///
    /// 只做一件事:回答「这个管道对象现在还在不在」。用途有二 ——
    /// ①连接超时后区分「服务端在但实例全忙」与「服务端根本没监听」;
    /// ②执行途中会话断开后区分「宿主进程没了」与「宿主还在、只是这条会话断了」。
    /// 没有它,这两组情况都会塌陷成同一个通用失败,而它们要求调用方做的事完全不同。
    ///
    /// Windows 的命名管道以文件形式暴露在 <c>\\.\pipe\</c> 下,故存在性可直接判定;
    /// 其他平台恒为 false —— 那里本就没有宿主。
    /// </summary>
    public static class ControlPipeProbe
    {
        public static bool Exists(string pipeName)
        {
            if (string.IsNullOrWhiteSpace(pipeName)) return false;
            if (!OperatingSystem.IsWindows()) return false;

            try
            {
                return File.Exists(@"\\.\pipe\" + pipeName);
            }
            catch (IOException)
            {
                return false;
            }
            catch (UnauthorizedAccessException)
            {
                // 拿不到访问权不等于不存在 —— 谎报"不存在"会把「宿主还在」误判成「宿主没了」。
                return true;
            }
        }
    }
}
