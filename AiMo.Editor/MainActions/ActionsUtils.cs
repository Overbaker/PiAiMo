// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 主业务动作（ActionsUtils）
// 评价: 结构清晰
// 建议: 可增加异常处理与日志
using AiMo.Compile;
using Microsoft.CodeAnalysis.CSharp.Scripting.Hosting;
using System.Diagnostics;
using System.Text;

namespace AiMo.Editor.MainActions
{
    static class ActionsUtils
    {
        /// <summary>
        /// 异常的可诊断文本。**根因在最前面,而且短**。
        ///
        /// 两个教训都来自 2026-09-02 真机:
        /// ① 先前只有 <c>CSharpObjectFormatter.FormatException(ex)</c> —— 它给外层异常与调用栈,
        ///    **不含 InnerException**。而 <c>XamlParseException</c> / <c>TargetInvocationException</c>
        ///    这类包装型异常的根因**只**在 InnerException 里,于是框里一个字都没露出真因。
        /// ② 补上 InnerException 后仍然读不到:外层那一屏栈帧把它挤出了屏幕,
        ///    而 MessageBox 不滚动也不换页。
        ///
        /// 所以顺序反过来:**最内层异常打头**,其后是各层的「类型: 消息」一行一条,
        /// 完整栈放最后(读不到也不影响定位)。写文件只当额外的一份,不作为唯一出口 ——
        /// 这台机器上 EDR 会拦写入。
        /// </summary>
        public static string FormatException(this Exception ex)
        {
            if (ex == null) return "(null exception)";

            var chain = new List<Exception>();
            for (Exception? cur = ex; cur != null && chain.Count < 8; cur = cur.InnerException)
            {
                chain.Add(cur);
            }
            Exception root = chain[chain.Count - 1];

            var text = new StringBuilder();
            text.AppendLine("ROOT CAUSE: " + root.GetType().FullName);
            text.AppendLine(root.Message);
            text.AppendLine();

            if (chain.Count > 1)
            {
                text.AppendLine("--- exception chain (outer to inner) ---");
                for (int i = 0; i < chain.Count; i++)
                {
                    text.AppendLine($"[{i}] {chain[i].GetType().Name}: {OneLine(chain[i].Message)}");
                }
                text.AppendLine();
            }

            if (!string.IsNullOrEmpty(root.StackTrace))
            {
                // 只留最上面几帧:根因的抛出点就在那里,而 MessageBox 不滚动 ——
                // 多印的每一行都在把上面的根因往屏幕外挤。全文在 log 里。
                string[] frames = root.StackTrace.Split('\n');
                text.AppendLine("--- root cause stack (top frames) ---");
                for (int i = 0; i < frames.Length && i < 12; i++)
                {
                    text.AppendLine(frames[i].TrimEnd());
                }
                if (frames.Length > 12) text.AppendLine($"... (+{frames.Length - 12} more)");
            }

            string full = text.ToString();
            string logPath = WriteDiagnosticLog(
                full + Environment.NewLine + "--- full outer trace ---" + Environment.NewLine
                + CSharpObjectFormatter.Instance.FormatException(ex));
            return logPath.Length == 0 ? full : full + Environment.NewLine + "(log: " + logPath + ")";
        }

        /// <summary>消息压成一行并截断 —— 链条那几行是给人一眼扫的,不是全文。</summary>
        static string OneLine(string message)
        {
            string flat = (message ?? "").Replace("\r", " ").Replace("\n", " ").Trim();
            return flat.Length <= 200 ? flat : flat.Substring(0, 200) + "...";
        }

        /// <summary>
        /// 把诊断全文写到临时目录。写不了就返回空 —— 诊断本身不该成为新的失败点,
        /// 而且这台机器上 EDR 确实会拦。**它只是额外一份,不是唯一出口。**
        /// </summary>
        static string WriteDiagnosticLog(string content)
        {
            try
            {
                string path = System.IO.Path.Combine(
                    System.IO.Path.GetTempPath(),
                    "aimo-editor-error-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".log");
                System.IO.File.WriteAllText(path, content);
                return path;
            }
            catch (Exception)
            {
                return "";
            }
        }

        public static async Task OpenPath(string path)
        {
            if (System.IO.Directory.Exists(path) || System.IO.File.Exists(path))
            {
                await Task.Run(() =>
                {
                    ProcessStartInfo startInfo = new ProcessStartInfo
                    {
                        FileName = path,
                        UseShellExecute = true,
                    };
                    Process.Start(startInfo);
                });
            }
        }
        public static async void SelectFileInWindows(string filePath)
        {
            if (System.IO.File.Exists(filePath))
            {
                await Task.Run(() =>
                {
                    ProcessStartInfo startInfo = new ProcessStartInfo
                    {
                        FileName = "explorer.exe",
                        Arguments = "/select, " + filePath,
                        UseShellExecute = true,
                    };
                    Process.Start(startInfo);
                });
            }
        }
        public static async void OpenWebsite(string url)
        {
            await Task.Run(() =>
            {
                try
                {
                    ProcessStartInfo startInfo = new ProcessStartInfo
                    {
                        FileName = url, // 确保网址以http或https开头
                        UseShellExecute = true // 在.NET Core或.NET 5及以上版本中需要设置
                    };
                    Process.Start(startInfo);
                }
                catch (Exception ex)
                {
                    string error = $"Cannot open website {url}\r\n" + ex.Message;
                    System.Windows.MessageBox.Show(error);
                }
            });
        }
        internal static readonly string[] separator = new string[] { "\r\n", "\n" };
        public static void SetTextToClipboard(string text)
        {
            //System.Threading.ThreadStateException:
            //“在可以调用 OLE 之前，必须将当前线程设置为单线程单元(STA)模式。
            //请确保您的 Main 函数带有 STAThreadAttribute 标记。”
            Thread t = new Thread(() => { System.Windows.Forms.Clipboard.SetText(text); });
            t.TrySetApartmentState(ApartmentState.STA);
            t.Start();
            t.Join();
        }
        public static string ReplaceCode(string code)
        {
            code = code.Replace("Console.WriteLine(", "Print(").Replace("Console.Write(", "Print(");
            return code;
        }
        public static string[] ConvertToLines(string text)
        {
            if (string.IsNullOrWhiteSpace(text)) return Array.Empty<string>();
            return Utils.FixNewlines(text).Split(separator, StringSplitOptions.None);
        }

        public static int GetFirstNonWhitespacePosition(this Microsoft.CodeAnalysis.Text.TextLine textLine)
        {
            // 获取文本内容
            string text = textLine.Text?.ToString(textLine.Span) ?? "";
            // 遍历文本内容，找到第一个非空格字符
            for (int i = 0; i < text.Length; i++)
            {
                if (!char.IsWhiteSpace(text[i]))
                {
                    // 返回该字符在行中的位置
                    return i;
                }
            }
            // 如果没有找到非空格字符，返回 -1
            return -1;
        }
    }
}
