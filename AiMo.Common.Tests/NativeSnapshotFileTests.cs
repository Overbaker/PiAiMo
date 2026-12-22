// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Operations;
using System.Security.Cryptography;
using System.Text;

namespace AiMo.Common.Tests;

public class NativeSnapshotFileTests
{
    [Fact]
    public void NewSnapshotHasTheHashOfTheExactWrittenBytes()
    {
        string path = Path.Combine(Path.GetTempPath(), Guid.NewGuid() + ".gh");
        byte[] bytes = Encoding.UTF8.GetBytes("immutable native snapshot");
        try
        {
            var receipt = NativeSnapshotFile.WriteNew(path, bytes, 1024, CancellationToken.None);
            Assert.Equal(bytes, File.ReadAllBytes(path)); Assert.Equal(bytes.Length, receipt.ByteLength);
            Assert.Equal("sha256:" + Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant(), receipt.ContentHash);
            Assert.Throws<IOException>(() => NativeSnapshotFile.WriteNew(path, new byte[] { 9 }, 1024, CancellationToken.None));
            Assert.Equal(bytes, File.ReadAllBytes(path));
        }
        finally { File.Delete(path); }
    }

    [Fact]
    public void InvalidSizeOrCancellationCannotCreateAnOutput()
    {
        string path = Path.Combine(Path.GetTempPath(), Guid.NewGuid() + ".gh");
        try
        {
            Assert.Throws<InvalidOperationException>(() => NativeSnapshotFile.WriteNew(path, Array.Empty<byte>(), 10, CancellationToken.None));
            Assert.Throws<InvalidOperationException>(() => NativeSnapshotFile.WriteNew(path, new byte[11], 10, CancellationToken.None));
            Assert.Throws<OperationCanceledException>(() => NativeSnapshotFile.WriteNew(path, new byte[10], 10, new CancellationToken(true)));
            Assert.False(File.Exists(path));
        }
        finally { File.Delete(path); }
    }
}
