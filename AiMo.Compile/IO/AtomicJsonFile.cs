// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Transport;

namespace AiMo.Common.IO
{
    /// <summary>
    /// 原子 JSON 发布:同目录唯一临时文件 → 写入 → Flush(true) 落盘 → 原子 rename。
    /// 目标已存在时拒绝覆盖(防同 RunId 重放覆盖已发布终态)。并发观察者只会看到「不存在」或「完整 JSON」,永不半写。
    /// </summary>
    public static class AtomicJsonFile
    {
        public static async Task WriteNewAsync<T>(string path, T value, CancellationToken cancellationToken = default)
        {
            if (string.IsNullOrEmpty(path))
            {
                throw new ArgumentException("Path is required.", nameof(path));
            }

            string fullPath = Path.GetFullPath(path);
            string directory = Path.GetDirectoryName(fullPath) ?? ".";
            Directory.CreateDirectory(directory);

            byte[] bytes = new UTF8Encoding(false).GetBytes(ControlJson.Serialize(value));
            string tempPath = Path.Combine(
                directory,
                "." + Path.GetFileName(fullPath) + "." + Guid.NewGuid().ToString("N") + ".tmp");

            try
            {
                using (var stream = new FileStream(
                    tempPath, FileMode.CreateNew, FileAccess.Write, FileShare.None,
                    bufferSize: 4096, useAsync: true))
                {
                    await stream.WriteAsync(bytes, 0, bytes.Length, cancellationToken).ConfigureAwait(false);
                    await stream.FlushAsync(cancellationToken).ConfigureAwait(false);
                    stream.Flush(flushToDisk: true);
                }

                PublishAtomically(tempPath, fullPath);
            }
            catch
            {
                TryDelete(tempPath);
                throw;
            }
        }

        /// <summary>
        /// 原子发布:create-if-not-exists 语义,目标已存在则失败(拒绝覆盖)。
        /// Windows 用 2 参 <see cref="File.Move(string,string)"/>(目标存在即抛,原子);
        /// Unix 用 <c>link()</c>(原子,已存在则 EEXIST 失败)——避免 POSIX rename 的静默替换导致并发下多个获胜者。
        /// </summary>
        static void PublishAtomically(string tempPath, string targetPath)
        {
            if (RuntimeInformation.IsOSPlatform(OSPlatform.Windows))
            {
                File.Move(tempPath, targetPath);
                return;
            }

            if (Link(tempPath, targetPath) != 0)
            {
                int errno = Marshal.GetLastWin32Error();
                throw new IOException($"Atomic publish failed for '{targetPath}' (errno {errno}).");
            }
            File.Delete(tempPath);
        }

        [DllImport("libc", SetLastError = true, EntryPoint = "link")]
        static extern int Link(string oldPath, string newPath);

        static void TryDelete(string path)
        {
            try
            {
                if (File.Exists(path))
                {
                    File.Delete(path);
                }
            }
            catch
            {
                // best-effort 清理,忽略。
            }
        }
    }
}
