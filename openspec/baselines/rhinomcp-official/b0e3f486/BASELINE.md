# Frozen official rhinomcp baseline

The sole parity baseline (host-integration 11.2; spec "官方 rhinomcp 为唯一对等基线"). McNeel's rhinomcp has no
machine-readable contract: its tool surface is C# `[McpServerTool]` attributes plus a Roslyn source generator. The
JSON here is the output of the in-repo extractor `tools/AiMo.OfficialBaseline` run on the pinned commit.

| | |
|---|---|
| upstream | https://github.com/mcneel/RhinoMCP |
| commit | `b0e3f486eb9ce8590cc06fd7e8585d06216ccd33` |
| committed | 2026-07-16T16:25:20-07:00 (Callum Sykes, "Updated the plugin") |
| scanned | tools: `rhino/plugin/Tools/**/*.cs`; record/class types: `rhino/plugin/**/*.cs` |
| file | `official-tools.json` |
| sha256 | `056afffa64a1176d30621a00353748dd5b433006ab6204df25937d29f874ed37` |
| tools | 39 = 17 Rhino + 11 GH1 (`g1_*`) + 11 GH2 (`g2_*`) |

Where the source is now: after this commit `mcneel/RhinoMCP` was rewritten to a two-commit redirect page
("You probably want RhinoAI", 2026-08-31 / 2026-09-06), so the pinned commit is no longer reachable there. The same
commit object (identical SHA, author and date) is reachable in `https://github.com/mcneel/rhinoai` on branch
`rhino-9.x`. Reproduce with:

```
git clone --filter=blob:none https://github.com/mcneel/rhinoai .aimo-build/rhinoai
git -C .aimo-build/rhinoai checkout b0e3f486eb9ce8590cc06fd7e8585d06216ccd33
dotnet run --project tools/AiMo.OfficialBaseline -- --source .aimo-build/rhinoai \
  --repository https://github.com/mcneel/RhinoMCP --commit b0e3f486eb9ce8590cc06fd7e8585d06216ccd33 \
  --committed 2026-07-16T16:25:20-07:00 \
  --note "mcneel/RhinoMCP was rewritten to a redirect after this commit (2026-08-31); the pinned commit is fetched from https://github.com/mcneel/rhinoai, where it is reachable on branch rhino-9.x." \
  --out openspec/baselines/rhinomcp-official/b0e3f486/official-tools.json
AIMO_OFFICIAL_RHINOMCP_SOURCE=.aimo-build/rhinoai dotnet test AiMo.Common.Tests --filter OfficialBaselineExtractorTests
```

The 2026-08-06 design recorded two conflicting splits of the 39 tools (`13 + 13 + 13` and `17 + 11 + 11`); the
extractor settles it: **17 + 11 + 11**. The three `_router_*` tools in `rhino/plugin/Internal/` are router plumbing
outside the tool root and are not part of the surface.

Updating the baseline = new upstream commit + regenerated JSON + new sha256 here + rerun of the parity report. Editing
`official-tools.json` by hand is forbidden (`RhinoMcpParityTests.TheFrozenBaseline_MatchesItsRecordedHash`).
