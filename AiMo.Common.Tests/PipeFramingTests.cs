// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Transport;
using CsCheck;
using Xunit;

namespace AiMo.Common.Tests
{
    /// <summary>
    /// 字节级帧编码(PBT **P8 帧协议**)。这里关心的是**帧边界**,不是 JSON 语义:
    /// 载荷可以是任意 UTF-8,读方必须精确切回来 —— 包括载荷里就带着换行的情况。
    /// </summary>
    public class PipeFramingTests
    {
        /// <summary>一次只喂几个字节,逼读方处理分段到达 —— 真实管道就是这么给数据的。</summary>
        sealed class DribbleStream : Stream
        {
            readonly byte[] data;
            readonly int chunk;
            int position;

            public DribbleStream(byte[] data, int chunk)
            {
                this.data = data;
                this.chunk = Math.Max(1, chunk);
            }

            public override int Read(byte[] buffer, int offset, int count)
            {
                int available = Math.Min(Math.Min(chunk, count), data.Length - position);
                if (available <= 0) return 0;
                Buffer.BlockCopy(data, position, buffer, offset, available);
                position += available;
                return available;
            }

            public override bool CanRead => true;
            public override bool CanSeek => false;
            public override bool CanWrite => false;
            public override long Length => data.Length;
            public override long Position { get => position; set => throw new NotSupportedException(); }
            public override void Flush() { }
            public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
            public override void SetLength(long value) => throw new NotSupportedException();
            public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        }

        static byte[] Framed(params string[] payloads)
        {
            var buffer = new MemoryStream();
            foreach (string payload in payloads) PipeFraming.Write(buffer, payload);
            return buffer.ToArray();
        }

        [Fact]
        public void AnyPayload_RoundtripsExactly() =>
            Generators.Text.Sample(payload =>
            {
                var stream = new MemoryStream(Framed(payload));
                return PipeFraming.Read(stream) == payload;
            }, iter: 500);

        [Fact]
        public void PayloadsContainingNewlines_SurviveIntact()
        {
            // 换行分隔帧正是被这种载荷打断的 —— 长度前缀必须完全无视它。
            const string payload = "{\"a\":\"line1\nline2\r\nline3\"}\n\n";

            var stream = new MemoryStream(Framed(payload));

            Assert.Equal(payload, PipeFraming.Read(stream));
            Assert.Null(PipeFraming.Read(stream));
        }

        [Fact]
        public void ConsecutiveFrames_KeepTheirBoundaries()
        {
            string[] payloads = { "", "a", "{\"k\":1}", new string('长', 500) };

            var stream = new MemoryStream(Framed(payloads));

            foreach (string expected in payloads)
            {
                Assert.Equal(expected, PipeFraming.Read(stream));
            }
            Assert.Null(PipeFraming.Read(stream));
        }

        [Fact]
        public void SegmentedDelivery_DoesNotChangeTheResult() =>
            Gen.Int[1, 7].Sample(chunk =>
            {
                string[] payloads = { "{\"first\":1}", new string('x', 300), "" };
                var stream = new DribbleStream(Framed(payloads), chunk);

                foreach (string expected in payloads)
                {
                    if (PipeFraming.Read(stream) != expected) return false;
                }
                return PipeFraming.Read(stream) == null;
            }, iter: 200);

        [Fact]
        public async Task AsyncAndSyncReaders_AgreeOnTheSameBytes()
        {
            string[] payloads = { "{\"a\":1}", new string('汉', 200) };
            byte[] bytes = Framed(payloads);

            var async = new DribbleStream(bytes, 3);
            foreach (string expected in payloads)
            {
                Assert.Equal(expected, await PipeFraming.ReadAsync(async, CancellationToken.None));
            }
            Assert.Null(await PipeFraming.ReadAsync(async, CancellationToken.None));
        }

        [Fact]
        public void CleanEof_IsNullButTornFrameThrows()
        {
            // 这两者必须可区分:正常收工 vs 对端半路死了。混同会把崩溃读成「没有更多消息」。
            Assert.Null(PipeFraming.Read(new MemoryStream(Array.Empty<byte>())));

            byte[] complete = Framed("{\"a\":1}");
            Assert.Throws<InvalidDataException>(() =>
                PipeFraming.Read(new MemoryStream(complete, 0, complete.Length - 1)));
            Assert.Throws<InvalidDataException>(() =>
                PipeFraming.Read(new MemoryStream(complete, 0, 2)));
        }

        [Fact]
        public void DeclaredLengthOutOfRange_IsRejectedWithoutAllocating()
        {
            foreach (int declared in new[] { int.MaxValue, -1, PipeFraming.MaxFrameBytes + 1 })
            {
                byte[] header =
                {
                    (byte)declared, (byte)(declared >> 8), (byte)(declared >> 16), (byte)(declared >> 24),
                };
                Assert.Throws<InvalidDataException>(() => PipeFraming.Read(new MemoryStream(header)));
            }
        }

        [Fact]
        public void OversizePayload_IsRejectedAtWriteTime()
        {
            var oversize = new string('x', PipeFraming.MaxFrameBytes + 1);

            Assert.Throws<InvalidDataException>(() => PipeFraming.Write(new MemoryStream(), oversize));
        }

        [Theory]
        [InlineData("{\"v\":3,\"verb\":\"Status\"}\n")]
        [InlineData("CreateSession\n")]
        public void LegacyNewlineFrames_AreNotSilentlyAccepted(string legacy)
        {
            // 旧写法把 JSON 直接换行送出。它的前 4 个字节会被当作长度前缀,于是要么越界被拒,
            // 要么切出一段与原文不同的垃圾 —— 无论哪种,都**不会**得到原始载荷。
            byte[] bytes = Encoding.UTF8.GetBytes(legacy);

            string? decoded = null;
            try
            {
                decoded = PipeFraming.Read(new MemoryStream(bytes));
            }
            catch (InvalidDataException)
            {
                return;
            }
            Assert.NotEqual(legacy, decoded);
        }
    }
}
