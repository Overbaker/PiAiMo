---
digest: "Use observed GH document/component identities and exact source/scope/version. GhCode is C#, not Python. Prefer document operations for graph work. Scaffolding does not create components. Keep tunable values in ports. Verify graph, outputs and previews. First save needs managed .gh output. Unknown effects require reconciliation; never replay writes to recover delivery."
name: aimo-gh-executor
description: >-
  Run Grasshopper-side AiMo C# against a live AiMoGH controller. Use when the request targets GH component execution with
  GHCSharpScriptInstance and SolveInstance() entrypoint.
user-invocable: false
disable-model-invocation: false
ai_status: approved
review:
  state: approved
  approved_note_path: Knowledge
updated: '2026-04-12T04:02:35.015Z'
---

# AiMo GH Executor

Execute one controlled Grasshopper pass against an `AiMoGH` controller and return a structured
`ExecutionReport`. Do not use this skill for Rhino-only scripts.

For error handling, error codes, output format, typed-operation rules and path resolution, see
`../aimo/SKILL.md`.

## Rhino or Grasshopper

布局、平面、体块、分区、场地和空间划分任务，默认用 Rhino C# 生成几何，并以 aimo_create_program 发布为可调参数程序。仅当用户明确要求 Grasshopper、交付物本身是 GH 定义、或任务是修改已打开的 GH 定义时才使用 Grasshopper。用户要求「参数化/可调」但未提 GH 时，用参数程序满足。采用默认路径时，用一句话告诉用户：已用 Rhino 生成并提供可调参数，如需 Grasshopper 可以说明。

Layout, floor plan, massing, zoning, site and spatial subdivision tasks default to Rhino C# geometry published through aimo_create_program as an adjustable parameter program. Use Grasshopper only when the user explicitly asks for it, the deliverable is a Grasshopper definition, or the task edits an open Grasshopper definition. Satisfy "parametric/adjustable" requests without a GH mention with the parameter program. When the default applies, tell the user in one sentence that Rhino with adjustable parameters was used and Grasshopper is available on request.

## Choose the lane first

**The lane order lives in `../aimo/SKILL.md`, under *Lane precedence*.** Read it there; it is not
restated here, because two copies of a judgement rule drift and neither one announces it.

What is specific to this skill is the *shape* of the first rung. **Use a typed operation** for
standard graph work — reading the canvas, searching the component catalog, adding/updating/deleting
components, connecting and disconnecting wires, setting and reading parameter values, running or
expiring the solution, building a whole subgraph in one call, capturing the preview.

> **Do not write C# for these.** A script that manipulates the canvas has to be compiled, installed
> onto a controller component, and solved — and it replaces whatever script that controller was
> holding. A typed operation does none of that.

Run `describe_capabilities` to see what exists. **This file lists no operations** — a list here would
drift from what the plugin accepts.

**Use the C# lane** for *custom algorithms*, or when a person asked for C#: geometry you compute yourself, iteration that no
component expresses, logic that needs local state across a solve. That is the rest of this document.

## Known limitation: third-party components and the active Rhino document

AiMo pins the Rhino document a GH session bakes into, and the whole AiMo script surface (`Bake`,
`Show`, …) is routed through it. A source-level guard keeps both script trees free of
`RhinoDoc.ActiveDoc`, so AiMo's own code cannot drift.

**Third-party components are outside that guard.** A component from another plugin may read
`RhinoDoc.ActiveDoc` internally during a solve; if the user switches the active Rhino document while a
solution is running, that component will act on the newly active document instead of the session
target. Nothing in AiMo can intercept this — it happens inside code we neither own nor call.

If a solve involves third-party components that bake or read document state, do not switch the active
Rhino document while it runs.

## Runtime Prerequisites

- `Rhino`, `Grasshopper`, and `AiMo.Grasshopper` must already be running.
- Nothing is placed on a canvas until a script actually has to run there. If the target document has no
  `AiMoGH` component, the runtime creates one work component for the run and reuses it on later runs.
  (Older builds also auto-inserted a zero-port "system status battery" into every open document; that
  object is retired — a file that still contains one simply has an ordinary `AiMoGH` on it.)
- AI-triggered runs are silent by default (no editor window popup).

## Target Resolution

| Scenario | Behavior |
|----------|----------|
| No targeting args | Defaults to the single open GH document; fails with `MultipleAiMoGHRegistered` if more than one document is open |
| Document has no `AiMoGH` | Creates one work component and runs on it |
| `--document-id` only | Targets that document, auto-selects controller |
| `--instance-id` specified | Exact controller targeting |
| Multiple work controllers, no instance target | **Fails** — run `gh_get_canvas_state` to list candidates |
| Document actively solving | Waits up to 10 seconds |
| A prior run's `--target-ref` | Resumes that exact canvas and component |

The table above is about the *canvas*. Choosing the **instance** comes first and is never automatic:
run `list-instances` and pass a `hostInstanceId`, because the router refuses to pick even when a
single Grasshopper is online. Once a run returns a `targetHandle`, that handle names the instance
too — carry it as `--target-ref` and stop sending `--host-instance-id`.

**Default operator rule**: within the chosen instance, start without canvas ids, let auto-selection
work, and ask only after a concrete error code comes back. Once a run succeeds, keep its
`targetHandle` — nothing carries the target forward for you.

## Script Contract

- One root-level class: `public class Script_Instance : GHCSharpScriptInstance`
- Entrypoint: `public override void SolveInstance()`
- No `namespace` wrapping
- Assign `Result` for structured return values; `Print(...)` output is also captured

### GH I/O Helpers

| Method | Purpose | Notes |
|--------|---------|-------|
| `GetItem<T>(paramName, out T value)` | Read single input | Use explicit generic: `GetItem<double>(...)` |
| `GetList<T>(paramName, out T[] array)` | Read input list | Use explicit generic: `GetList<Curve>(...)` |
| `GetTree<T>(paramName, out DataTree<T>)` | Read input tree | |
| `SetItem<T>(paramName, T value)` | Write single output | |
| `SetList<T>(paramName, IEnumerable<T>)` | Write output list | Do not pass collections to `SetItem` |
| `SetTree<T>(paramName, DataTree<T>)` | Write output tree | |

- `paramName` must be a stable compile-time constant string.
- Same param name must be consistent across calls for port alignment.

### Minimal Shape

```csharp
using AiMoCore;
using Rhino.Geometry;

public class Script_Instance : GHCSharpScriptInstance
{
    public override void SolveInstance()
    {
        const string StartPointParam = "Start Point";
        const string SegmentsParam = "Segments";

        GetItem<Point3d>(StartPointParam, out Point3d startPoint);
        SetItem<int>(SegmentsParam, 3);
        Print("hello from AiMoGH");
        Result = "ok";
    }
}
```

## Command

Runs go to the resident router. **Pick the instance first** — the router never picks one for you,
not even when only one is online:

```bash
node skills/aimo/scripts/aimo-router-client.ts list-instances
node skills/aimo/scripts/aimo-router-client.ts execute --target Grasshopper \
  --host-instance-id "<id from list-instances>" --agent-id "my-agent" \
  --document-id "<canvas>" --instance-id "<AiMoGH component>" --code "<C# source>"
```

`--document-id` and `--instance-id` are sent as given. Naming a component that is not there fails
with a stable code — the run is never moved to some other component on the canvas.

Once a run returns a `targetHandle`, pass it back as `--target-ref` on every later call: it resumes
the same session, canvas and component, and it is the only thing that survives the router restarting.
Carry the same `--agent-id` with it; `--conversation-id` is trace-only and never locks, reserves or
transfers the canvas, its document lease or the session — two conversations may run on the same
canvas, admitted by the document lease alone.

## Failure Handling

A run yields **exactly one** terminal `ExecutionReport`. Read its `ErrorCode` — the stable,
machine-readable one — never the sentence next to it.

**Fail-fast**: a failed run is terminal. Report the `ErrorCode` and stop — never retry with a
mutated script, never edit the local `.cs` as a workaround, never reuse a previous result.

The code set is not listed here: it is published machine-readably by the router
(`AiMo.Router.exe --wire-spec`), and a guard test keeps that publication honest. A copy in prose is a
copy that goes stale while still reading as authoritative. See `../aimo/SKILL.md` for what the four
code families mean and which one demands which response.

Target ambiguity is the code family you will hit most here. The handling order never changes:
run `gh_get_canvas_state` to list candidates, let the user choose, then lock the target. Never guess one.

## Target Leasing

The target (`documentId` + `instanceId`) is leased **per run**, held for the request's
`deadlineUtc` and released the moment the run reaches a terminal state. A second run against the
same component while one is in flight fails immediately with `TargetAiMoGHBusy` — it does not queue.

## Testing in a separate definition first (optional)

As in Rhino, this is optional and for changes you are unsure about; small, well-understood changes run directly. Not available inside a design-workflow node, which is fixed to its accepted document.

- Create a new definition with the observed `gh_create_document` operation and target the document identity it returns; place only the components under test and the inputs they need, and run the same code there. Never copy the whole definition. The new definition appears on the canvas only if the canvas was empty; the user's definition stays displayed.
- A separate definition isolates the graph only. It shares the Rhino document: baking, and third-party components that use the active Rhino document (see the known limitation above), still write to the user's Rhino model. Do not bake from a test definition.
- Nothing is merged back. Apply the change to the user's definition as a normal execution; a test execution is not delivery evidence.
- Do not save the test definition. It cannot be closed while unsaved, so leave it open and tell the user it is a disposable test definition they can close without saving. Never close a definition you did not create.

## Boundaries

- Always targets an existing or auto-created `AiMoGH` component.
- `TargetAiMoGHBusy` → wait or target a different controller.
- Document solving state → the runtime schedules the run after the current solution completes.

- Preview preparation with `gh_prepare_preview` preserves definition-controlled Hidden unless `ShowHidden: true` is explicit.
- For colored deliverables, you can bake into the session-bound Rhino document with object/layer colors before verifying with `capture_viewport`. Baking changes the Rhino document and requires edit permission.
