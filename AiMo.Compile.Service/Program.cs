// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using System.Text.Json.Nodes;
using AiMo.Compile.Service;

// Usage: AiMo.Compile.Service --references <dir>
// A resident sidecar: the reference metadata is loaded once (~250-300 MB, ~1.3 s) and every compile after
// that is milliseconds. It speaks JsonlPeer frames on stdio and owns nothing else: no files, no network,
// no assembly loading of what it compiles.
// Usage: AiMo.Compile.Service --gh-interface --format gh|ghx  (definition bytes on stdin, facts JSON on stdout)
// A separate one-shot mode: it reads archived public-interface facts offline and exits. It never loads
// the compile reference set, never opens Rhino/Grasshopper and never solves the definition.
if (args.Length > 0 && args[0] == "--gh-interface") return GhInterfaceMode.Run(args);

string? referenceDirectory = null;
for (int i = 0; i < args.Length; i++)
    if (args[i] == "--references" && i + 1 < args.Length) referenceDirectory = args[++i];
if (referenceDirectory is null) { Console.Error.WriteLine("usage: AiMo.Compile.Service --references <dir>"); return 2; }

var compiler = new CandidateCompiler(referenceDirectory);
var server = new JsonlServer(Console.OpenStandardOutput());
using var shutdown = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; shutdown.Cancel(); };

server.Handle("ping", (_, _) => new JsonObject
{
    ["ready"] = compiler.Ready,
    ["lanes"] = new JsonArray(compiler.Lanes.Select(lane => (JsonNode?)JsonValue.Create(lane)).ToArray()),
    ["references"] = new JsonObject(compiler.References.Select(kv => KeyValuePair.Create<string, JsonNode?>(kv.Key, kv.Value))),
    ["rssMb"] = Environment.WorkingSet / (1024 * 1024),
});

server.Handle("compile", (parameters, token) =>
{
    string? source = parameters?["source"]?.GetValue<string>();
    if (source is null) return Validation(new CandidateValidation("not_run", [], "source_required", compiler.References));
    string lane = parameters?["lane"]?.GetValue<string>() ?? "CSharpCode";
    return Validation(compiler.Compile(source, lane, token));
});

await server.RunAsync(Console.OpenStandardInput(), shutdown.Token);
return 0;

static JsonObject Validation(CandidateValidation value)
{
    var diagnostics = new JsonArray();
    foreach (var d in value.Diagnostics)
        diagnostics.Add(new JsonObject { ["line"] = d.Line, ["column"] = d.Column, ["code"] = d.Code, ["message"] = d.Message, ["severity"] = d.IsError ? "error" : "warning" });
    var references = new JsonObject(value.References.Select(kv => KeyValuePair.Create<string, JsonNode?>(kv.Key, kv.Value)));
    var result = new JsonObject { ["validation"] = value.Validation, ["diagnostics"] = diagnostics, ["references"] = references };
    if (value.Reason is not null) result["reason"] = value.Reason;
    return result;
}
