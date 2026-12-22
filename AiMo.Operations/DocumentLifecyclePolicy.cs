// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;

namespace AiMo.Common.Operations
{
    /// <summary>
    /// 文档生命周期操作(Rhino 4 条 + GH 4 条)共用的拒绝规则。
    ///
    /// 它只认路径、脏标记与调用方给的消息,不认识 <c>RhinoDoc</c> / <c>GH_Document</c> —— 于是这些判定
    /// **在 Linux 上就能被测到**,而两个宿主工程是 net8.0-windows、只能在真机上编译。
    /// 收成一份也是为了不让两端各自漂出一套稍有不同的拒绝行为:它们原先是两份逐字重复的私有副本。
    /// 一律抛 <see cref="InvalidOperationException"/>,由 <c>OperationHost</c> 转成 OperationExecutionFailed。
    /// </summary>
    public static class DocumentLifecyclePolicy
    {
        /// <summary>
        /// 一条路径是否**完全限定**(Windows 词法)。宿主永远跑在 Windows 上,所以判据是 Windows 的。
        ///
        /// 这里手写而不是调 <see cref="Path.IsPathFullyQualified(string)"/>,理由与本类存在的理由相同:
        /// 那个 API 的语义随**运行平台**变,在 Linux 上喂 <c>C:\dir\a.3dm</c> 会得到 Windows 上相反的答案,
        /// 于是这条判定就只能在真机上验 —— 而本类的全部意义正是让这些判定在 Linux 上可测。
        /// 手写版是纯词法、平台无关的,真机侧另有一条 Windows-only 测试断言它与 BCL 逐个吻合。
        ///
        /// 判据(已对 2026-07-31 han 实测的五个样本逐个核对):
        /// <c>C:\a</c> 与 <c>\\server\share\a</c> 完全限定;
        /// <c>\a</c>(驱动器相对)、<c>C:a</c>(该盘当前目录相对)、<c>/a</c> 都不是。
        /// </summary>
        public static bool IsFullyQualifiedWindowsPath(string path)
        {
            if (string.IsNullOrEmpty(path)) return false;

            static bool IsSeparator(char c) => c == '\\' || c == '/';
            static bool IsDriveLetter(char c) => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');

            // 分隔符开头:UNC(`\\server\share`、`\\?\C:\…`)与设备路径(`\??\C:\…`)。
            // **第二个字符是 `?` 也算**,这是 BCL 的判据(`PathInternal.IsPartiallyQualified`:
            // 首字符是分隔符时,只要次字符是 `?` 或分隔符就算完全限定)。
            // 漏掉 `?` 那一支会让 `\??\C:\x` 被误拒 —— 那是合法的 Windows 路径形式。
            if (path.Length >= 2 && IsSeparator(path[0]) && (IsSeparator(path[1]) || path[1] == '?')) return true;

            // 驱动器 + 分隔符。少了分隔符就是 `C:a` —— 那按该盘的**当前目录**解析,不是完全限定。
            return path.Length >= 3 && IsDriveLetter(path[0]) && path[1] == ':' && IsSeparator(path[2]);
        }

        /// <summary>
        /// 相对路径按宿主进程的当前目录解析 —— 那既不是调用方的目录、也不是任何人能预测的东西,
        /// 文件会落在谁都找不到的地方。
        ///
        /// **判据是"完全限定"而不是 <see cref="Path.IsPathRooted(string)"/>**(tasks.md 10.11):
        /// 后者在 Windows 上对 <c>\dir\a.3dm</c>(驱动器相对)与 <c>C:a.3dm</c>(该盘当前目录相对)
        /// **都返回 true**,而这两种恰恰仍按宿主的当前目录/驱动器解析 —— 上面那条理由并没被挡住
        /// (2026-07-31 han 实测确认)。这是一次**会拒掉此前被接受的输入**的行为收紧,是有意的。
        /// </summary>
        public static string RequireAbsolutePath(string path, string parameterName)
        {
            string trimmed = (path ?? "").Trim();
            if (trimmed.Length == 0)
            {
                throw new InvalidOperationException($"{parameterName} is required.");
            }
            if (!IsFullyQualifiedWindowsPath(trimmed))
            {
                throw new InvalidOperationException(
                    $"{parameterName} must be a fully qualified path (a drive root like C:\\dir\\file, "
                    + $"or a UNC path like \\\\server\\share\\file): {trimmed}");
            }
            return trimmed;
        }

        /// <summary>先挡掉不可预测的相对路径,再挡掉不存在的文件。</summary>
        public static string RequireExistingFile(string path, string parameterName)
        {
            string trimmed = RequireAbsolutePath(path, parameterName);
            if (!File.Exists(trimmed))
            {
                throw new InvalidOperationException("File not found: " + trimmed);
            }
            return trimmed;
        }

        /// <summary>
        /// 从未保存过的文档没有路径,宿主的 Save 会退化成弹另存为对话框并占住 UI 线程 —— 而 run 正在等它,
        /// 那就是一次挂死。明确要求改用 save-as,而不是让调用方等一个它看不见的对话框。
        /// <paramref name="documentKind"/> 由调用方给:Rhino 说 document、GH 说 definition,两句都已真机验过。
        /// </summary>
        public static void RequireSavedBefore(string documentPath, string saveAsOperation, string documentKind)
        {
            if (string.IsNullOrEmpty(documentPath))
            {
                throw new DocumentSaveAsRequiredException(
                    $"This {documentKind} has never been saved; use {saveAsOperation} with a path.");
            }
        }

        /// <summary>
        /// A read-only export of a whole document (e.g. Rhino <c>export_snapshot</c>) checks a version the caller names:
        /// OperationHost checks generations for mutating operations only. Zero means "not supplied" and exports the current
        /// version; a non-zero <paramref name="expected"/> must equal <paramref name="actual"/>. Mapped to TargetGenerationMismatch.
        /// </summary>
        public static void RequireExactGeneration(long expected, long actual)
        {
            if (expected != 0 && expected != actual)
            {
                throw new TargetGenerationMismatchException($"Target is at generation {actual}, request expected {expected}.");
            }
        }

        /// <summary>
        /// 未保存改动必须由调用方处置。默认替它丢掉是最坏的选择:一次 open/close 就能静默毁掉用户手里的工作,
        /// 而报告里只写着"成功"。消息由调用方给 —— 两端措辞不同且都已真机验过。
        /// </summary>
        public static void RequireNoUnsavedChanges(bool modified, string refusal)
        {
            if (modified)
            {
                throw new InvalidOperationException(refusal);
            }
        }
    }
}
