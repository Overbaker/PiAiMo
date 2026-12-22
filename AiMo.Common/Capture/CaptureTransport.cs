// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using AiMo.Common.Transport;

namespace AiMo.Common.Capture
{
    public static class CaptureTransport
    {
        public static Task<CaptureFrameReply> SendAsync(CaptureFrame frame, bool allowSpool = true) =>
            SendCoreAsync(frame, allowSpool, ExchangeAsync,
                (id, wire) => CaptureSpool.Write(CaptureSpool.DefaultDirectory, id, wire));

        // Inject only the I/O boundary so failures (including ACL/path failures) can be tested without Rhino.
        internal static async Task<CaptureFrameReply> SendCoreAsync(CaptureFrame frame, bool allowSpool,
            Func<byte[], Task<CaptureFrameReply>> exchange, Action<Guid, string> spool)
        {
            try
            {
                if (frame == null) throw new ArgumentNullException(nameof(frame));
                string wire = ControlJson.Serialize(frame) + "\n";
                byte[] bytes = Encoding.UTF8.GetBytes(wire);
                if (bytes.Length > CaptureSpool.FrameLimit) return Failure("frame_too_large", "capture frame exceeds 12 MiB");
                try { return await exchange(bytes).ConfigureAwait(false); }
                catch (Exception error) when (error is IOException || error is TimeoutException || error is OperationCanceledException)
                {
                    // An ACK may have been lost: captureId makes spool replay idempotent.
                    if (!allowSpool) return Failure("clipboard_offline", Reason(error));
                    try { spool(Guid.Parse((string)frame.Record["captureId"]!), wire); }
                    catch (Exception spoolError) { return Failure("capture_spool_failed", Reason(spoolError)); }
                    return Failure("connector_not_running", Reason(error));
                }
            }
            catch (Exception error) { return Failure("unexpected", Reason(error)); }
        }

        static string Reason(Exception error) => error.GetType().Name + ": " + error.Message;
        static CaptureFrameReply Failure(string code, string detail) => new CaptureFrameReply
            { Ok = false, Code = code, Detail = HostCaptureText.ShortReason(detail) };

        static async Task<CaptureFrameReply> ExchangeAsync(byte[] bytes)
        {
            using (var pipe = new NamedPipeClientStream(".", ControlPipeNames.Capture(Environment.UserName), PipeDirection.InOut, PipeOptions.Asynchronous))
            using (var deadline = new CancellationTokenSource(2000))
            {
                await pipe.ConnectAsync(2000, deadline.Token).ConfigureAwait(false);
                await pipe.WriteAsync(bytes, 0, bytes.Length, deadline.Token).ConfigureAwait(false);
                using (var reply = new MemoryStream())
                {
                    var one = new byte[1];
                    while (reply.Length < 4096)
                    {
                        if (await pipe.ReadAsync(one, 0, 1, deadline.Token).ConfigureAwait(false) == 0) throw new IOException("capture_pipe_closed");
                        if (one[0] == 10)
                        {
                            var result = ControlJson.Deserialize<CaptureFrameReply>(Encoding.UTF8.GetString(reply.ToArray()));
                            if (result == null || (result.Ok ? result.State != "queued" && result.State != "sent" : string.IsNullOrWhiteSpace(result.Code)))
                                return Failure("record_invalid", "capture pipe returned an invalid reply");
                            if (result.Detail != null) result.Detail = HostCaptureText.ShortReason(result.Detail);
                            return result;
                        }
                        reply.WriteByte(one[0]);
                    }
                    return Failure("record_invalid", "capture pipe reply exceeds 4096 bytes");
                }
            }
        }
    }
}
