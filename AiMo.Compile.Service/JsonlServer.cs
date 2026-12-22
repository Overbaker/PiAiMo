// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace AiMo.Compile.Service;

/// <summary>
/// Line-delimited JSON RPC over stdio, wire-compatible with the cloud's <c>JsonlPeer</c>:
/// <c>{"version":1,"type":"request","id":…,"method":…,"params":…,"deadline":…}</c> in,
/// <c>{"version":1,"type":"response","id":…,"result":…}</c> or <c>{…,"error":"code"}</c> out,
/// and <c>{"type":"cancel","id":…}</c> aborts a running request. Frames are capped at 1 MiB like the peer.
/// </summary>
public sealed class JsonlServer
{
    public const int MaxFrame = 1024 * 1024;
    readonly Dictionary<string, Func<JsonNode?, CancellationToken, JsonNode?>> _methods = new(StringComparer.Ordinal);
    readonly Dictionary<string, CancellationTokenSource> _running = new(StringComparer.Ordinal);
    readonly SemaphoreSlim _write = new(1, 1);
    readonly Stream _output;

    public JsonlServer(Stream output) { _output = output; }

    public void Handle(string method, Func<JsonNode?, CancellationToken, JsonNode?> handler) => _methods[method] = handler;

    public async Task RunAsync(Stream input, CancellationToken shutdown)
    {
        using var reader = new StreamReader(input, new UTF8Encoding(false), false, 64 * 1024);
        while (!shutdown.IsCancellationRequested)
        {
            string? line = await reader.ReadLineAsync(shutdown).ConfigureAwait(false);
            if (line is null) return;
            if (line.Length == 0) continue;
            if (Encoding.UTF8.GetByteCount(line) > MaxFrame) { await WriteAsync(new JsonObject { ["version"] = 1, ["type"] = "response", ["id"] = "?", ["error"] = "rpc_frame_too_large" }); continue; }
            JsonObject? frame;
            try { frame = JsonNode.Parse(line) as JsonObject; } catch (JsonException) { frame = null; }
            if (frame is null || frame["version"]?.GetValue<int>() != 1) continue;
            string type = frame["type"]?.GetValue<string>() ?? "";
            string id = frame["id"]?.GetValue<string>() ?? "";
            if (id.Length == 0 || id.Length > 128) continue;
            if (type == "cancel") { lock (_running) { if (_running.TryGetValue(id, out var running)) running.Cancel(); } continue; }
            if (type != "request") continue;
            string method = frame["method"]?.GetValue<string>() ?? "";
            double deadline = frame["deadline"]?.GetValue<double>() ?? 0;
            double remaining = deadline - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (remaining <= 0) { await WriteAsync(Reply(id, null, "rpc_deadline_passed")); continue; }
            if (!_methods.TryGetValue(method, out var handler)) { await WriteAsync(Reply(id, null, "rpc_method_unknown")); continue; }
            var cts = CancellationTokenSource.CreateLinkedTokenSource(shutdown);
            cts.CancelAfter(TimeSpan.FromMilliseconds(Math.Min(remaining, 600_000)));
            lock (_running) _running[id] = cts;
            // Requests run concurrently: Roslyn shares the reference metadata, and a slow compile must not block a ping.
            _ = Task.Run(async () =>
            {
                JsonObject reply;
                try
                {
                    JsonNode? result = handler(frame["params"], cts.Token);
                    reply = cts.Token.IsCancellationRequested ? Reply(id, null, "rpc_cancelled") : Reply(id, result, null);
                }
                catch (OperationCanceledException) { reply = Reply(id, null, "rpc_cancelled"); }
                catch (Exception) { reply = Reply(id, null, "rpc_handler_failed"); }
                finally { lock (_running) _running.Remove(id); cts.Dispose(); }
                await WriteAsync(reply).ConfigureAwait(false);
            }, CancellationToken.None);
        }
    }

    static JsonObject Reply(string id, JsonNode? result, string? error)
    {
        var frame = new JsonObject { ["version"] = 1, ["type"] = "response", ["id"] = id };
        if (error is not null) frame["error"] = error; else frame["result"] = result ?? JsonValue.Create<object?>(null);
        return frame;
    }

    async Task WriteAsync(JsonObject frame)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(frame.ToJsonString() + "\n");
        if (bytes.Length > MaxFrame) bytes = Encoding.UTF8.GetBytes(Reply(frame["id"]!.GetValue<string>(), null, "rpc_frame_too_large").ToJsonString() + "\n");
        await _write.WaitAsync().ConfigureAwait(false);
        try { await _output.WriteAsync(bytes).ConfigureAwait(false); await _output.FlushAsync().ConfigureAwait(false); }
        finally { _write.Release(); }
    }
}
