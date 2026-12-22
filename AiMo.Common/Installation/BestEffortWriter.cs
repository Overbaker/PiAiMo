// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Text;

namespace AiMo.Common.Installation
{
    // Setup's transcript is diagnostic only: a full or failed sink must never interrupt a committed installation.
    public sealed class BestEffortWriter : TextWriter
    {
        private readonly TextWriter inner;
        private bool failed;

        public BestEffortWriter(TextWriter inner) { this.inner = inner; }

        public override Encoding Encoding => inner.Encoding;

        public override void Write(char value) => Guard(() => inner.Write(value));
        public override void Write(string? value) => Guard(() => inner.Write(value));
        public override void WriteLine(string? value) => Guard(() => inner.WriteLine(value));
        public override void Flush() => Guard(inner.Flush);

        private void Guard(Action write)
        {
            if (failed) return;
            try { write(); }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException || error is ObjectDisposedException) { failed = true; }
        }
    }
}
