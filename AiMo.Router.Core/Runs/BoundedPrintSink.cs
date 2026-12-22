// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text;

namespace AiMo.Router.Core.Runs
{
    /// <summary>
    /// 有界的 Print 收集器。
    ///
    /// 存在的理由是一条常驻进程独有的失败路径:脚本可以在一个循环里不停 <c>Print</c>,
    /// 而它有整整十分钟的截止时间可用。无界收集的两个结局都很难看 ——
    /// 要么 router 把内存吃光,要么产出一份**超过 16 MiB 分帧上限**的终态报告,
    /// 于是那份报告连经 <c>GetRun</c> 都取不回来:运行成功了,结果永远拿不到。
    ///
    /// 截断**必须说出来**。悄悄丢掉尾部会让调用方读到一份看起来完整、实际缺了关键几行的输出,
    /// 而它无从知道自己在看一份残片。
    /// </summary>
    public sealed class BoundedPrintSink
    {
        public const int DefaultMaxLines = 10_000;
        public const int DefaultMaxBytes = 2 * 1024 * 1024;

        readonly object gate = new object();
        readonly List<string> lines = new();
        readonly int maxLines;
        readonly int maxBytes;

        int bytes;
        int dropped;

        public BoundedPrintSink(int maxLines = DefaultMaxLines, int maxBytes = DefaultMaxBytes)
        {
            if (maxLines < 1) throw new ArgumentOutOfRangeException(nameof(maxLines));
            if (maxBytes < 1) throw new ArgumentOutOfRangeException(nameof(maxBytes));

            this.maxLines = maxLines;
            this.maxBytes = maxBytes;
        }

        /// <summary>被丢弃的行数。</summary>
        public int Dropped { get { lock (gate) return dropped; } }

        public void Add(string? text)
        {
            string line = text ?? "";
            lock (gate)
            {
                if (lines.Count >= maxLines || bytes >= maxBytes)
                {
                    dropped++;
                    return;
                }

                // **单行也要受字节预算约束。**
                // 只看"已存了多少"、再无条件收下整行,等于允许一行任意大 ——
                // 第一条就是 15 MiB 的 base64 时,预算是 2 MiB 也拦不住,
                // 而产出的报告会超过 16 MiB 分帧上限,连经 GetRun 都取不回来。
                int size = Encoding.UTF8.GetByteCount(line);
                int remaining = maxBytes - bytes;
                if (size > remaining)
                {
                    lines.Add(Clip(line, remaining));
                    bytes = maxBytes;
                    dropped++;
                    return;
                }

                lines.Add(line);
                bytes += size;
            }
        }

        /// <summary>按 UTF-8 字节裁剪,且不切断代理对 —— 半个字符会让整份报告的 JSON 编码出问题。</summary>
        static string Clip(string line, int budgetBytes)
        {
            if (budgetBytes <= 0) return "";

            int chars = Math.Min(line.Length, budgetBytes);
            while (chars > 0 && Encoding.UTF8.GetByteCount(line.AsSpan(0, chars)) > budgetBytes) chars--;
            if (chars > 0 && char.IsHighSurrogate(line[chars - 1])) chars--;
            return line[..chars];
        }

        /// <summary>取快照。被截断时**追加一行明说**,而不是让调用方以为自己拿到了全部输出。</summary>
        public string[] ToArray()
        {
            lock (gate)
            {
                if (dropped == 0) return lines.ToArray();

                var snapshot = new string[lines.Count + 1];
                lines.CopyTo(snapshot);
                snapshot[^1] = $"[aimo] {dropped} further print line(s) dropped: output exceeded "
                    + $"{maxLines} lines / {maxBytes} bytes.";
                return snapshot;
            }
        }
    }
}
