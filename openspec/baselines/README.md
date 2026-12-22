# Parity baselines

Baselines live here, outside every change directory, so archiving a change can never break the parity tests
(`RhinoMcpParityTests.ParityBaseline_PathExists` refuses baseline files inside `openspec/changes/`).

## The rule

**McNeel's official `mcneel/RhinoMCP` is the only parity baseline.** New capabilities align to it. The community
project `jingcheng-chen/rhinomcp` takes no part in any parity judgement: it neither obliges AiMo to implement a
command nor excuses an AiMo operation from justification.

| Path | What it is | Who writes it |
|---|---|---|
| `rhinomcp-official/b0e3f486/official-tools.json` | The official tool surface at commit `b0e3f486…`: every `[McpServerTool]` with its parameters (name, C# and JSON type, required-ness, default, description, record fields) and result shapes | the extractor only (`tools/AiMo.OfficialBaseline`) |
| `rhinomcp-official/b0e3f486/BASELINE.md` | upstream, commit, sha256 of the JSON, how to reproduce it | by hand, together with a regenerated JSON |
| `aimo-official-alignment.json` | AiMo's answer to each official tool: one counterpart operation (with name mappings, error-payload classes and a reason for every divergence) or a documented non-equivalence | by hand |
| `aimo-extra-operations.json` | the reverse table: every registered AiMo operation that answers no official tool, each with the reason it exists | by hand |
| `rhinomcp-parity-matrix.md` | the parity report, generated from the four inputs above and the live host catalogs | the parity test (`AIMO_WRITE_PARITY_REPORT=1`) |
| `rhinomcp-community-reference/a71aeb75/` | the former community baseline, moved here unchanged (sha256 intact) | historical reference only; nothing reads it |

## What the parity report checks (`AiMo.Common.Tests/RhinoMcpParityTests`)

- Every official tool has exactly one decision; an alignment entry naming a non-official tool is red.
- For a counterpart, the parameter surface is compared by name (snake/camel → Pascal, or an explicit mapping), JSON
  type, array item type and required-ness, including the fields of record-typed parameters; every AiMo parameter
  with no official counterpart is listed too. The result surface is compared by path presence and JSON type through
  objects and arrays. Every difference is a divergence that must carry a reason in the alignment file; a documented
  divergence that no longer diverges is red.
- Every registered operation is either a counterpart or in the reverse table with a reason; stale reverse entries are red.
- Upstream defaults are recorded but not compared, because AiMo schemas publish no `default` keyword.

## Updating the official baseline

Only by moving to a new upstream commit: regenerate `official-tools.json` with the extractor, record the new commit
and sha256 in a new `rhinomcp-official/<short sha>/BASELINE.md`, point `OfficialParity` at it, and rerun the parity
report. **Never edit a frozen JSON by hand**; the recorded sha256 is checked on every test run, and with
`AIMO_OFFICIAL_RHINOMCP_SOURCE` set to a checkout of the pinned commit the JSON is re-derived and compared byte for byte.
