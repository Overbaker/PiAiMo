// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.Common.Router;
using System.Security.Cryptography;

namespace AiMo.Router.Tests;

public class UpdatePayloadTransferTests
{
    private static string Hash(byte[] bytes) => Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();

    [Fact]
    public async Task ExactContentCopiesAndLeavesCallerStreamsOpen()
    {
        byte[] bytes = [1, 2, 3, 4]; using var input = new MemoryStream(bytes); using var output = new MemoryStream();
        long progress = 0;
        await UpdatePayloadTransfer.CopyVerifiedAsync(input, output, bytes.Length, Hash(bytes), n => progress = n, default);
        Assert.Equal(bytes, output.ToArray()); Assert.Equal(4, progress); Assert.True(input.CanRead); Assert.True(output.CanWrite);
    }

    [Theory]
    [InlineData(3)][InlineData(5)]
    public async Task OversizedAndTruncatedPayloadsNeverSucceed(int claimed)
    {
        byte[] bytes = [1, 2, 3, 4]; using var input = new MemoryStream(bytes); using var output = new MemoryStream();
        await Assert.ThrowsAsync<InvalidDataException>(() => UpdatePayloadTransfer.CopyVerifiedAsync(input, output, claimed, Hash(bytes), _ => { }, default));
        if (claimed < bytes.Length) Assert.Equal(0, output.Length);
    }

    [Fact]
    public async Task CorruptedPayloadIsRejectedAtCorrectSize()
    {
        using var input = new MemoryStream([1, 2, 3]); using var output = new MemoryStream();
        await Assert.ThrowsAsync<InvalidDataException>(() => UpdatePayloadTransfer.CopyVerifiedAsync(input, output, 3, Hash([3, 2, 1]), _ => { }, default));
    }

    [Fact]
    public async Task CancellationStopsFurtherChunks()
    {
        byte[] bytes = new byte[200000]; using var input = new MemoryStream(bytes); using var output = new MemoryStream();
        using var cancellation = new CancellationTokenSource();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => UpdatePayloadTransfer.CopyVerifiedAsync(input, output, bytes.Length, Hash(bytes), _ => cancellation.Cancel(), cancellation.Token));
        Assert.Equal(65536, output.Length);
    }

    [Fact]
    public async Task InvalidBoundsAreRejectedBeforeReading()
    {
        using var input = new MemoryStream([1]); using var output = new MemoryStream();
        await Assert.ThrowsAsync<InvalidDataException>(() => UpdatePayloadTransfer.CopyVerifiedAsync(input, output, 301L * 1024 * 1024, Hash([1]), _ => { }, default));
        Assert.Equal(0, input.Position); Assert.Equal(0, output.Length);
    }
}
