// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// task 10.7:文档生命周期(Rhino 4 条 + GH 4 条)的拒绝判定。这些操作原先**只有真机覆盖** ——
    /// 判定藏在两个 net8.0-windows 工程的私有静态里,Linux 上编都编不了,于是每验一次路径校验
    /// 都要开一次 Rhino。抽进契约之后它们在这里就能被钉住。
    ///
    /// **10.11 落地后这里能证明的东西变多了**:路径判定改用手写的 Windows 词法
    /// (<c>DocumentLifecyclePolicy.IsFullyQualifiedWindowsPath</c>)而不是随平台变的
    /// <c>Path.IsPathRooted</c>,于是盘符、UNC、驱动器相对这些**宿主真正会收到的形式**
    /// 现在在 Linux 上就能拿真串测。
    ///
    /// **仍然证明不了的那一半**:需要一个**真实存在的文件**的用例。Linux 上存在的文件是
    /// <c>/tmp/…</c>,按 Windows 词法它不合格;而 <c>C:\…</c> 在 Linux 上又不可能存在。
    /// 那几条因此按本仓既有惯例在非 Windows 上跳过。
    /// </summary>
    public class DocumentLifecyclePolicyTests
    {
        /// <summary>宿主真正会收到的形状。**不用 <c>Path.GetTempPath()</c>** —— 那在 Linux 上是
        /// <c>/tmp/</c>,按 Windows 词法根本不是完全限定路径,拿它测等于测了个不会发生的场景。</summary>
        static string RootedPath(string fileName) => @"C:\AiMoTests\" + fileName;

        /// <summary>10.11 的核心:哪些串算完全限定。五个样本逐个对应 2026-07-31 han 上的 pwsh 实测值。</summary>
        [Theory]
        [InlineData(@"C:\Users\a.3dm", true)]
        [InlineData(@"\\server\share\a.3dm", true)]
        [InlineData(@"\Users\a.3dm", false)]      // 驱动器相对:按当前盘的当前目录解析
        [InlineData("C:a.3dm", false)]            // 该盘当前目录相对
        [InlineData("/Users/a.3dm", false)]       // Windows 上同样是驱动器相对
        [InlineData("documents/example.3dm", false)]
        [InlineData("", false)]
        // 设备路径:首字符是分隔符、次字符是 `?` —— BCL 判为完全限定,手写版必须跟上。
        [InlineData(@"\??\C:\x", true)]
        [InlineData("/??/C:/x", true)]
        public void IsFullyQualifiedWindowsPath_MatchesTheRealMachineMeasurements(string path, bool expected)
        {
            Assert.Equal(expected, DocumentLifecyclePolicy.IsFullyQualifiedWindowsPath(path));
        }

        /// <summary>
        /// 手写词法必须与 BCL 在**真机上**逐个吻合 —— 否则我们只是换了一套自己的规则。
        /// 这条在 Linux 上跳过:`Path.IsPathFullyQualified` 在那里给的是 Unix 词法的答案。
        /// </summary>
        [Theory]
        [InlineData(@"C:\Users\a.3dm")]
        [InlineData(@"\\server\share\a.3dm")]
        [InlineData(@"\Users\a.3dm")]
        [InlineData("C:a.3dm")]
        [InlineData("/Users/a.3dm")]
        public void IsFullyQualifiedWindowsPath_AgreesWithTheBcl_OnWindows(string path)
        {
            if (!OperatingSystem.IsWindows()) return;

            Assert.Equal(Path.IsPathFullyQualified(path), DocumentLifecyclePolicy.IsFullyQualifiedWindowsPath(path));
        }

        [Theory]
        [InlineData("")]
        [InlineData("   ")]
        [InlineData("\t")]
        [InlineData(null)]
        public void RequireAbsolutePath_RejectsEmpty(string? path)
        {
            InvalidOperationException error = Assert.Throws<InvalidOperationException>(
                () => DocumentLifecyclePolicy.RequireAbsolutePath(path!, "Path"));

            Assert.Equal("Path is required.", error.Message);
        }

        [Fact]
        public void RequireAbsolutePath_RejectsRelativePath()
        {
            InvalidOperationException error = Assert.Throws<InvalidOperationException>(
                () => DocumentLifecyclePolicy.RequireAbsolutePath("documents/example.3dm", "Path"));

            Assert.Contains("must be a fully qualified path", error.Message);
            Assert.Contains("documents/example.3dm", error.Message);
        }

        /// <summary>两端的参数都是从 wire 上来的,首尾空白必须在判定之前削掉,否则拒绝理由会指向一个看不出问题的串。</summary>
        [Fact]
        public void RequireAbsolutePath_TrimsBeforeJudging()
        {
            string absolute = RootedPath("example.3dm");

            Assert.Equal(absolute, DocumentLifecyclePolicy.RequireAbsolutePath("  " + absolute + " \t", "Path"));
        }

        [Fact]
        public void RequireExistingFile_RejectsMissingFile()
        {
            string path = RootedPath(Guid.NewGuid().ToString("N") + ".3dm");

            InvalidOperationException error = Assert.Throws<InvalidOperationException>(
                () => DocumentLifecyclePolicy.RequireExistingFile(path, "Path"));

            Assert.Equal("File not found: " + path, error.Message);
        }

        /// <summary>相对路径要在"存不存在"之前被拒:否则拒绝理由会变成 File not found,把调用方引去找一个错的原因。</summary>
        [Fact]
        public void RequireExistingFile_RejectsRelativePathBeforeCheckingExistence()
        {
            // 名字随机且先断言它不存在:若这个相对名恰好在测试进程的当前目录里存在,
            // 「把存在性检查提前」这种改动仍会走到绝对路径那条拒绝上,于是突变从本测试底下溜过去。
            string relative = Guid.NewGuid().ToString("N") + ".3dm";
            Assert.False(File.Exists(relative));

            InvalidOperationException error = Assert.Throws<InvalidOperationException>(
                () => DocumentLifecyclePolicy.RequireExistingFile(relative, "Path"));

            Assert.Contains("must be a fully qualified path", error.Message);
            Assert.Contains(relative, error.Message);
        }

        /// <summary>需要真实存在的文件,而 <c>C:\…</c> 只在真机上存在 —— 故非 Windows 跳过。</summary>
        [Fact]
        public void RequireExistingFile_AcceptsExistingFile()
        {
            if (!OperatingSystem.IsWindows()) return;

            string path = Path.GetTempFileName();
            try
            {
                Assert.Equal(path, DocumentLifecyclePolicy.RequireExistingFile("  " + path + "  ", "Path"));
            }
            finally
            {
                File.Delete(path);
            }
        }

        [Theory]
        [InlineData("save_document", "document")]
        [InlineData("gh_save_document", "definition")]
        public void RequireSavedBefore_RejectsNeverSavedDocument(string saveAsOperation, string documentKind)
        {
            InvalidOperationException error = Assert.ThrowsAny<InvalidOperationException>(
                () => DocumentLifecyclePolicy.RequireSavedBefore("", saveAsOperation, documentKind));

            Assert.Equal(
                $"This {documentKind} has never been saved; use {saveAsOperation} with a path.",
                error.Message);
        }

        [Fact]
        public void RequireSavedBefore_AcceptsDocumentWithAPath()
        {
            DocumentLifecyclePolicy.RequireSavedBefore(RootedPath("saved.3dm"), "save_document", "document");
        }

        /// <summary>
        /// 这条规矩两端共用:有未保存改动就不替调用方决定丢弃。静默毁掉工作、报告却写着"成功",是最坏的默认值。
        /// </summary>
        [Fact]
        public void RequireNoUnsavedChanges_RejectsModifiedDocumentWithTheCallersWording()
        {
            const string refusal = "That definition has unsaved changes; save it before closing.";

            InvalidOperationException error = Assert.Throws<InvalidOperationException>(
                () => DocumentLifecyclePolicy.RequireNoUnsavedChanges(true, refusal));

            Assert.Equal(refusal, error.Message);
        }

        [Fact]
        public void RequireNoUnsavedChanges_AcceptsUnmodifiedDocument()
        {
            DocumentLifecyclePolicy.RequireNoUnsavedChanges(false, "unused refusal");
        }
    }
}
