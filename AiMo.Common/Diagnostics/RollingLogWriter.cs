// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Text;
using System.Threading;

namespace AiMo.Common.Diagnostics
{
    internal sealed class RollingLogWriter
    {
        readonly object gate = new object();
        readonly string directory;
        readonly string name;
        readonly long maximumBytes;
        readonly int retainedFiles;
        long droppedWrites;

        public RollingLogWriter(string directory, string name, long maximumBytes = 2 * 1024 * 1024, int retainedFiles = 5)
        {
            this.directory = directory;
            this.name = name;
            this.maximumBytes = maximumBytes;
            this.retainedFiles = retainedFiles;
        }

        public long DroppedWrites => Interlocked.Read(ref droppedWrites);

        public void Write(string line)
        {
            lock (gate)
            {
                try
                {
                    byte[] bytes = new UTF8Encoding(false).GetBytes(line + Environment.NewLine);
                    if (maximumBytes <= 0 || retainedFiles < 1 || bytes.LongLength > maximumBytes)
                    { Interlocked.Increment(ref droppedWrites); return; }
                    Directory.CreateDirectory(directory);
                    string path = Path.Combine(directory, name + ".log");
                    if (File.Exists(path) && new FileInfo(path).Length > maximumBytes - bytes.LongLength)
                    {
                        if (retainedFiles == 1) File.Delete(path);
                        else
                        {
                            File.Delete(path + "." + (retainedFiles - 1));
                            for (int i = retainedFiles - 2; i >= 1; i--)
                                if (File.Exists(path + "." + i)) File.Move(path + "." + i, path + "." + (i + 1));
                            File.Move(path, path + ".1");
                        }
                    }
                    using (var stream = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
                        stream.Write(bytes, 0, bytes.Length);
                }
                catch (Exception) { Interlocked.Increment(ref droppedWrites); }
            }
        }
    }
}
