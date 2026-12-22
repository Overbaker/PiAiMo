// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Security.Cryptography;
using System.Threading;

namespace AiMo.Common.Operations
{
    /// <summary>Writes a newly allocated snapshot without overwriting any existing file.</summary>
    public static class NativeSnapshotFile
    {
        public sealed class Receipt
        {
            public long ByteLength { get; }
            public string ContentHash { get; }
            internal Receipt(long length, string hash) { ByteLength = length; ContentHash = hash; }
        }

        public static Receipt WriteNew(string path, byte[] bytes, int maxBytes, CancellationToken cancellation)
        {
            if (bytes == null) throw new ArgumentNullException(nameof(bytes));
            if (maxBytes < 1 || bytes.Length == 0 || bytes.Length > maxBytes)
                throw new InvalidOperationException("Native snapshot is empty or exceeds the byte limit.");
            cancellation.ThrowIfCancellationRequested();
            string hash;
            using (var sha = SHA256.Create())
                hash = "sha256:" + BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant();
            bool created = false;
            try
            {
                using (var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    created = true;
                    for (int offset = 0; offset < bytes.Length; offset += 65536)
                    {
                        cancellation.ThrowIfCancellationRequested();
                        output.Write(bytes, offset, Math.Min(65536, bytes.Length - offset));
                    }
                    output.Flush(true);
                }
            }
            catch
            {
                if (created) { try { File.Delete(path); } catch (IOException) { } catch (UnauthorizedAccessException) { } }
                throw;
            }
            return new Receipt(bytes.LongLength, hash);
        }
    }
}
