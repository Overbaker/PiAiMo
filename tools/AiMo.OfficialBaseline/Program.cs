// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
using AiMo.OfficialBaseline;

// Usage:
//   dotnet run --project tools/AiMo.OfficialBaseline -- \
//     --source <checkout of the upstream repository at the pinned commit> \
//     --repository <url> --commit <full sha> --committed <ISO date> [--note <text>] \
//     --out openspec/baselines/rhinomcp-official/<short sha>/official-tools.json
//
// Prints the sha256 of the written file; record it in the baseline's BASELINE.md.
// Updating the baseline = new commit + new sha256 + rerun the parity report. Never edit the JSON by hand.

var options = new Dictionary<string, string>(StringComparer.Ordinal);
for (int i = 0; i + 1 < args.Length; i += 2)
{
    if (!args[i].StartsWith("--", StringComparison.Ordinal)) break;
    options[args[i][2..]] = args[i + 1];
}

string[] required = { "source", "repository", "commit", "committed", "out" };
string[] missing = required.Where(k => !options.ContainsKey(k)).ToArray();
if (missing.Length > 0)
{
    Console.Error.WriteLine("Missing: " + string.Join(", ", missing.Select(m => "--" + m)));
    return 2;
}

IReadOnlyList<SourceFile> sources = OfficialBaselineExtractor.ReadSources(options["source"]);
string json = OfficialBaselineExtractor.Extract(
    sources,
    new UpstreamInfo(options["repository"], options["commit"], options["committed"], options.GetValueOrDefault("note")));

string output = Path.GetFullPath(options["out"]);
Directory.CreateDirectory(Path.GetDirectoryName(output)!);
File.WriteAllText(output, json, new System.Text.UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
Console.WriteLine($"{OfficialBaselineExtractor.Sha256Hex(json)}  {output}");
return 0;
