// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
#if NET8_0_OR_GREATER
using System;
using System.IO;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace AiMo.Common.Router;

internal static class UpdatePayloadTransfer
{
    internal static async Task CopyVerifiedAsync(Stream input, Stream output, long size, string sha256,
        Action<long> progress, CancellationToken cancellation)
    {
        if (size < 1 || size > 300L * 1024 * 1024 || !Regex.IsMatch(sha256, "^[a-f0-9]{64}$")) throw new InvalidDataException("更新下载边界无效。");
        using var digest = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buffer = new byte[65536]; long total = 0;
        while (true)
        {
            cancellation.ThrowIfCancellationRequested();
            int count = await input.ReadAsync(buffer, cancellation);
            if (count == 0) break;
            total += count;
            if (total > size) throw new InvalidDataException("更新包超过声明大小。");
            digest.AppendData(buffer, 0, count);
            await output.WriteAsync(buffer.AsMemory(0, count), cancellation);
            progress(total);
        }
        if (total != size || !Convert.ToHexString(digest.GetHashAndReset()).Equals(sha256, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("更新包大小或摘要校验失败。");
    }
}
#endif
