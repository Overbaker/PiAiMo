// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.Linq;
using System.Text;

namespace AiMo.Common.Canvas
{
    /// <summary>
    /// 由清单机械导出 L0 摘要。
    ///
    /// ⛔ 这里**不得**出现任何模型调用或外部请求。摘要是检索的第一跳，一旦它依赖外部调用，
    /// "冷启动索引一整个目录"就从一次批量文件读取变成 N 次远程往返 —— 那正是分层要避免的事。
    /// </summary>
    public static class GhAssetDigestExporter
    {
        /// <summary>首行按 UTF-8 截到这个长度。截断处不留省略号，截断这一事实由完整的 `Purpose.Text` 本身可查。</summary>
        public const int PurposeFirstLineMaxBytes = 120;

        public static GhAssetDigest From(GhAssetManifest manifest)
        {
            if (manifest == null) throw new ArgumentNullException(nameof(manifest));

            return new GhAssetDigest
            {
                FilePath = manifest.FilePath,
                FileName = manifest.FileName,
                ContentHash = manifest.ContentHash,
                PurposeFirstLine = FirstLine(manifest.Purpose?.Text ?? ""),
                ObjectCount = manifest.ObjectCount,
                WireCount = manifest.WireCount,
                GroupCount = manifest.GroupCount,
                LibraryCount = manifest.Libraries?.Length ?? 0,

                // 核心库以空 id 写进库表，因而"库表非空"恒为真，判不出任何东西。
                HasNonCoreLibraries = manifest.Libraries?.Any(library => library.Id != Guid.Empty) ?? false,
            };
        }

        static string FirstLine(string text)
        {
            int cut = text.IndexOfAny(new[] { '\r', '\n', '.', '。' });
            string head = cut < 0 ? text : text.Substring(0, cut);
            return TruncateUtf8(head.Trim(), PurposeFirstLineMaxBytes);
        }

        /// <summary>
        /// 按**字节**截断，但不切开一个字符。直接 <c>Substring</c> 是按 char 数截，
        /// 中文与 emoji 下会给出远超预算的字节数；而按字节硬切又会留下半个码位，产生非法 UTF-8。
        /// </summary>
        static string TruncateUtf8(string text, int maxBytes)
        {
            if (Encoding.UTF8.GetByteCount(text) <= maxBytes) return text;

            int length = 0;
            int bytes = 0;
            var enumerator = System.Globalization.StringInfo.GetTextElementEnumerator(text);
            while (enumerator.MoveNext())
            {
                string element = (string)enumerator.Current;
                int elementBytes = Encoding.UTF8.GetByteCount(element);
                if (bytes + elementBytes > maxBytes) break;

                bytes += elementBytes;
                length += element.Length;
            }

            return text.Substring(0, length);
        }
    }
}
