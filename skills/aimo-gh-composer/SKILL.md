---
digest: "Redirect to aimo-gh-executor, Controller composition. Scaffolding only generates code; it never creates a component. Select the observed component and inspect the scaffold before applying. Reconcile an applied action instead of replaying it."
name: aimo-gh-composer
description: >-
  Scaffold and apply deterministic AiMoGH controller code. Use when a custom
  controller script is needed. Canvas discovery, component search and wiring are
  typed operations on aimo-gh-executor, not composer work.
user-invocable: false
disable-model-invocation: false
ai_status: review
review:
  draft_id: 874a4d0a-f3b5-44e2-97ce-e9d5709819be
  draft_path: inbox/ai-staging/SKILL-summary.md
  state: pending
  revision: 1
updated: '2026-04-07T15:36:57.057Z'
---

# AiMo GH Composer

Generate and install a custom AiMoGH controller script. `ComponentScaffold` is offline;
`ComponentApply` installs the script onto a live controller.

For error handling, error codes, output format, and path resolution, see `../aimo/SKILL.md`.

## Scope: this is the code escape hatch, not the canvas API

**The lane order lives in `../aimo/SKILL.md`, under *Lane precedence*.** Read it there; it is not
restated here. This skill is the second rung — the compiled C# lane — reached when no operation
covers the task, or when a person asked for C#.

Canvas discovery, component search, wiring, parameter values and solving are **typed operations** on
`aimo-gh-executor` (`gh_get_canvas_state`, `gh_search_components`, `gh_connect_components`, …).
Use those. They are validated before they touch the canvas and they leave the controller's script alone.

Composer exists for the one thing operations cannot do: **running C# you wrote**. The four inspection
verbs it used to carry (`canvas inspect`, `plugins inspect`, `plugins match`, `component inspect`) are
gone — each of them worked by installing a probe script onto the user's controller, solving once, and
parsing text back out. Typed operations answer the same questions without touching the script at all,
and keeping both would have meant two implementations slowly disagreeing about the same canvas.

## CLI Commands

The composer is its own router verb, not a lane of `Execute`. Spec parsing, script generation and
target locking all live behind the router, sharing the same contracts as the executors, so nothing
can drift between the two sides.

```bash
node skills/aimo/scripts/aimo-router-client.ts compose \
  --host-instance-id "<id from list-instances>" --agent-id "my-agent" \
  --action ComponentApply --spec '<json>'
```

| `--action` | Live | Purpose |
|------------|-------|---------|
| `ComponentScaffold` | No | Generate controller code from a JSON spec |
| `ComponentApply` | Yes | Install that code (and its declared wires) on an `AiMoGH` component |

**`ComponentApply` replaces the target component's script** — that is what the action is for, so it
takes no extra consent flag. `ComponentScaffold` never contacts Grasshopper.

`ComponentApply` creates the work controller itself when the document has none.

## Options

| Option | Applies to | Purpose |
|--------|------------|---------|
| `--spec <json>` | scaffold, apply | JSON component spec, **as text** (not a path) |
| `--output-path <path>` | scaffold, apply | Router-side path to write the generated code to |
| `--instance-id <guid>` | apply | Pin the AiMoGH component |
| `--document-id <guid>` | apply | Pin the GH document |
| `--timeout-seconds <n>` | apply | Per-step deadline (default 120) |

Unknown options are rejected — a typo never silently degrades into a default.

## Output and Failure Handling

Every verb yields one JSON object.

- Success: `{ "ok": true, ... }` plus verb-specific payload (`code` / `outputPath` / `report`).
- Failure: `{ "ok": false, "errorCode": "...", "errorDetail": "..." }`.

**Fail-fast**: stop on the first failure and report the `errorCode`.

Two codes are specific to composition: `TargetInfoMissing` (the first step produced no target metadata,
so there is nothing to lock onto) and `TargetChanged` (a later step of a multi-step `apply` hit a
different component — continuing would write two halves of one change to two places). The rest of the
set is published machine-readably by the router; see `../aimo/SKILL.md`.

`apply` is three steps: install the component script, apply the declared wires, reinstall the component
script. The third step is not optional — the wiring script is single-use, and leaving it installed would
strand the user's component holding wiring code. It runs even when step two fails.

## Target Locking

`ComponentApply` is three live steps — install script, apply wires, restore script. The target is
pinned by **identity**: taken from the first step's `TargetInfo`, and every later step must hit the
same `DocumentId + InstanceId` or the whole apply aborts with `TargetChanged` rather than writing
half the work to another component.

This is identity pinning, **not** an exclusive lease held across the three steps: each inner run
releases its host lease when it reaches its terminal, so another run can interleave between steps.
What it guarantees is that the apply never *continues* onto a different component — not that nothing
else touches this one meanwhile.

## Examples

```bash
client="node skills/aimo/scripts/aimo-router-client.ts"
$client list-instances                                # → pick a hostInstanceId; the router never picks
host="<id from list-instances>"
agent="my-agent"   # refused when empty; keep it stable across calls that share a session
spec='{"...":"your composer spec"}'

# Scaffold (generates code, touches no canvas) then apply
$client compose --host-instance-id "$host" --agent-id "$agent" --action ComponentScaffold \
  --spec "$spec" --output-path "generated/controller.cs"
$client compose --host-instance-id "$host" --agent-id "$agent" --action ComponentApply --spec "$spec"

# Pin the target canvas and component explicitly
$client compose --host-instance-id "$host" --agent-id "$agent" --action ComponentApply --spec "$spec" \
  --document-id "<canvas>" --instance-id "<AiMoGH component>"
```

`--output-path` is a **router-side** path: the router writes there, not this client's working
directory. Omit it and the generated code comes back in the response instead.

A successful apply returns a `targetHandle` like any other run. Carry it as `--target-ref` on every
later call — it names the instance, the canvas and the component in one string, so it replaces both
`--host-instance-id` and the explicit ids above, and it is what keeps a follow-up apply on the
component you just wrote to. Keep sending the same `--agent-id` alongside it: resume resolves the
binding by `(ControlSessionId, AgentId)`, so a handle presented under a different agent will not
resolve. `--conversation-id` is trace-only — it never locks, reserves or transfers the component,
its document lease or the session. See Target Locking in `../aimo/SKILL.md`.

To find the component types and instance ids a spec's `wires` refer to, use the typed operations
`gh_search_components` and `gh_get_canvas_state` on `aimo-gh-executor` — not the composer.

In Windows PowerShell use `;` as the command separator, not `&&`.

## JSON Spec Contract

Field names are **canonical, single-spelling**. Unknown fields, duplicate keys and duplicate port
names are rejected — the old alias soup (`label` / `name` / `title` all meaning the same thing)
turned every typo into a silent default.

| Field | Required | Type | Purpose |
|-------|----------|------|---------|
| `displayLabel` | yes | string | Component display name |
| `summary` | yes | string | Component description |
| `using` | no | string[] | Extra using directives |
| `inputs` | no | port[] | Input ports |
| `outputs` | no | port[] | Output ports |
| `body` | for `apply` | string[] | Statements inserted into `SolveInstance()` |
| `wires` | no | wire[] | Wire additions, applied once during `ComponentApply` |

Port: `{ "name": string, "type": string, "access": "Item" | "List" | "Tree", "description": string }`
(`access` defaults to `Item`).

Wire: `{ "sourceInstanceId": string, "sourceOutput": string, "targetInstanceId": string, "targetInput": string }`
— use `"self"` for the controller component.

### Auto-Bound Variables

Each input port generates locals before `body` runs:

- Item input `BaseSurface` → `bool hasBaseSurface` + `Surface baseSurface`
- List input `Curves` → `bool hasCurves` + `Curve[] curves`
- Tree input `Panels` → `bool hasPanels` + `DataTree<Brep> panels`

Use the auto-bound names in `body`.

### Body Rules

- Use the GH I/O helpers from `aimo-gh-executor` (`GetItem<T>`, `SetList<T>`, …).
- Match the helper to the data shape: `SetItem` for one value, `SetList` for a collection, `SetTree` for a tree.
- Match RhinoCommon return types exactly (`Brep.CreateEdgeSurface()` returns `Brep`, not `Brep[]`).
- Prefer tunable values as GH inputs over hardcoding them in `body`.

## Boundaries

- Wires are additive at apply time only; they are not continuously re-enforced.
- `TargetAiMoGHBusy` → wait, or target a different controller.
- Code generation is deterministic: the same spec produces byte-identical output on any machine.
