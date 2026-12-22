// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Linq;

namespace AiMo.GhArchive
{
    /// <summary>
    /// 归档路径参数的 fail-closed 校验。
    ///
    /// 检查顺序是**契约的一部分，不是实现细节**：形状 → 扩展名 → 存在性。
    /// 扩展名必须排在存在性之前，否则一个 <c>/etc/shadow</c> 之类的路径会先走到存在性检查，
    /// 也就意味着**在拒绝它之前已经去碰过文件系统了**。fail-closed 要求拒绝发生在触达之前。
    /// </summary>
    public static class GhArchivePath
    {
        public static readonly string[] AllowedExtensions = { ".gh", ".ghx" };

        /// <summary>
        /// 通过则返回规范化后的绝对路径，否则抛 <see cref="ArgumentException"/>
        /// （操作层据此映射 <c>InvalidOperationParameters</c>，见 design F5）。
        ///
        /// ⚠ 这里**不做目录沙箱**：本能力的用途之一就是给定任意目录批量索引 <c>.gh</c>（tasks 8.16），
        /// 限定根目录会让它失去意义。要加范围限制的话，该限制属于调用方的授权层，不属于这一层。
        /// </summary>
        public static string Validate(string filePath)
        {
            if (string.IsNullOrWhiteSpace(filePath))
            {
                throw new ArgumentException("File path must not be empty.", nameof(filePath));
            }

            if (!Path.IsPathFullyQualified(filePath))
            {
                throw new ArgumentException(
                    $"File path must be fully qualified: '{filePath}'.", nameof(filePath));
            }

            // 先判扩展名。放到存在性之后就等于"先打开再说"，那正是 fail-closed 要避免的。
            string extension = Path.GetExtension(filePath);
            if (!AllowedExtensions.Contains(extension, StringComparer.OrdinalIgnoreCase))
            {
                throw new ArgumentException(
                    $"File extension must be one of {string.Join(", ", AllowedExtensions)}: '{filePath}'.",
                    nameof(filePath));
            }

            // 规范化掉 `..` 与多余分隔符，让后续的存在性检查与实际读取指向同一个文件。
            string full = Path.GetFullPath(filePath);
            if (!File.Exists(full))
            {
                throw new ArgumentException($"File does not exist: '{filePath}'.", nameof(filePath));
            }

            return full;
        }

        /// <summary>目录版本，用于批量扫描（tasks 4.9 的 <c>gh_scan_gh_folder</c>）。</summary>
        public static string ValidateFolder(string folderPath)
        {
            if (string.IsNullOrWhiteSpace(folderPath))
            {
                throw new ArgumentException("Folder path must not be empty.", nameof(folderPath));
            }

            if (!Path.IsPathFullyQualified(folderPath))
            {
                throw new ArgumentException(
                    $"Folder path must be fully qualified: '{folderPath}'.", nameof(folderPath));
            }

            string full = Path.GetFullPath(folderPath);
            if (!Directory.Exists(full))
            {
                throw new ArgumentException($"Folder does not exist: '{folderPath}'.", nameof(folderPath));
            }

            return full;
        }
    }
}
