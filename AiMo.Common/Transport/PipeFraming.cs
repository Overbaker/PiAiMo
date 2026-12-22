// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace AiMo.Common.Transport
{
    /// <summary>
    /// 管道帧编码:4 字节小端长度前缀 + 该长度的 UTF-8 JSON。控制管道与会话管道共用。
    ///
    /// 换掉换行分隔是为了正确性:<c>capture_viewport</c> / <c>gh_capture_preview</c> 回传数 MB base64,
    /// 而旧的「WriteLine + WaitForPipeDrain 走 0 缓冲管道」在这种载荷下正是背压死锁的入口 ——
    /// 写方等对端读、读方等整行读完,双方都不动。长度前缀让读方按已知字节数推进,且帧边界精确。
    ///
    /// **不双读换行帧**:旧格式一律拒绝,不留过渡分支。
    /// </summary>
    public static class PipeFraming
    {
        /// <summary>单帧上限。载荷本身有 4 MiB 上限,超过这里说明对端出了错,直接拒。</summary>
        public const int MaxFrameBytes = 16 * 1024 * 1024;

        public static void Write(Stream stream, string payload)
        {
            byte[] frame = Encode(payload);
            stream.Write(frame, 0, frame.Length);
            stream.Flush();
        }

        public static async Task WriteAsync(Stream stream, string payload, CancellationToken cancellationToken)
        {
            byte[] frame = Encode(payload);
            await stream.WriteAsync(frame, 0, frame.Length, cancellationToken).ConfigureAwait(false);
            await stream.FlushAsync(cancellationToken).ConfigureAwait(false);
        }

        /// <summary>读一帧。对端正常关闭返回 null;读到半个帧视为畸形。</summary>
        public static string? Read(Stream stream)
        {
            byte[] header = new byte[4];
            if (!Fill(stream, header, headerRead: true))
            {
                return null;
            }
            byte[] body = new byte[LengthOf(header)];
            Fill(stream, body, headerRead: false);
            return Encoding.UTF8.GetString(body);
        }

        public static async Task<string?> ReadAsync(Stream stream, CancellationToken cancellationToken)
        {
            byte[] header = new byte[4];
            if (!await FillAsync(stream, header, true, cancellationToken).ConfigureAwait(false))
            {
                return null;
            }
            byte[] body = new byte[LengthOf(header)];
            await FillAsync(stream, body, false, cancellationToken).ConfigureAwait(false);
            return Encoding.UTF8.GetString(body);
        }

        static byte[] Encode(string payload)
        {
            byte[] body = Encoding.UTF8.GetBytes(payload ?? "");
            if (body.Length > MaxFrameBytes)
            {
                throw new InvalidDataException($"Frame of {body.Length} bytes exceeds the {MaxFrameBytes} byte limit.");
            }
            byte[] frame = new byte[4 + body.Length];
            frame[0] = (byte)body.Length;
            frame[1] = (byte)(body.Length >> 8);
            frame[2] = (byte)(body.Length >> 16);
            frame[3] = (byte)(body.Length >> 24);
            Buffer.BlockCopy(body, 0, frame, 4, body.Length);
            return frame;
        }

        static int LengthOf(byte[] header)
        {
            int length = header[0] | (header[1] << 8) | (header[2] << 16) | (header[3] << 24);
            if (length < 0 || length > MaxFrameBytes)
            {
                throw new InvalidDataException($"Declared frame length {length} is out of range.");
            }
            return length;
        }

        /// <summary>填满 buffer。<paramref name="headerRead"/> 时首字节即 EOF 表示对端正常关闭,返回 false。</summary>
        static bool Fill(Stream stream, byte[] buffer, bool headerRead)
        {
            int offset = 0;
            while (offset < buffer.Length)
            {
                int read = stream.Read(buffer, offset, buffer.Length - offset);
                if (read == 0)
                {
                    if (headerRead && offset == 0) return false;
                    throw new InvalidDataException("Stream ended in the middle of a frame.");
                }
                offset += read;
            }
            return true;
        }

        static async Task<bool> FillAsync(Stream stream, byte[] buffer, bool headerRead, CancellationToken cancellationToken)
        {
            int offset = 0;
            while (offset < buffer.Length)
            {
                int read = await stream.ReadAsync(buffer, offset, buffer.Length - offset, cancellationToken).ConfigureAwait(false);
                if (read == 0)
                {
                    if (headerRead && offset == 0) return false;
                    throw new InvalidDataException("Stream ended in the middle of a frame.");
                }
                offset += read;
            }
            return true;
        }
    }
}
