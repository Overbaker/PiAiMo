---
digest: "Use the authorized Rhino target and observed C# lane. Preserve editable geometry and parameter intent. Use authorized artifact bindings, never arbitrary device paths. Compile success is not design acceptance: inspect current previews and outputs. Reconcile uncertain effects before another write; use managed outputs for delivery."
name: aimo-rhino-executor
description: >-
  Run Rhino-side AiMo C# against a live Rhino document. Use when the request
  targets Rhino command execution with CSharpScriptInstance and Main()
  entrypoint.
user-invocable: false
disable-model-invocation: false
ai_status: approved
review:
  state: approved
  approved_note_path: Knowledge-2.md
updated: '2026-04-12T04:02:41.946Z'
---

# AiMo Rhino Executor

Run Rhino-only AiMo work and get a structured `ExecutionReport` back. Do not use this skill for
Grasshopper-side scripts.

For error handling, output format, typed-operation rules and path resolution, see `../aimo/SKILL.md`.

## Rhino or Grasshopper

布局、平面、体块、分区、场地和空间划分任务，默认用 Rhino C# 生成几何，并以 aimo_create_program 发布为可调参数程序。仅当用户明确要求 Grasshopper、交付物本身是 GH 定义、或任务是修改已打开的 GH 定义时才使用 Grasshopper。用户要求「参数化/可调」但未提 GH 时，用参数程序满足。采用默认路径时，用一句话告诉用户：已用 Rhino 生成并提供可调参数，如需 Grasshopper 可以说明。

Layout, floor plan, massing, zoning, site and spatial subdivision tasks default to Rhino C# geometry published through aimo_create_program as an adjustable parameter program. Use Grasshopper only when the user explicitly asks for it, the deliverable is a Grasshopper definition, or the task edits an open Grasshopper definition. Satisfy "parametric/adjustable" requests without a GH mention with the parameter program. When the default applies, tell the user in one sentence that Rhino with adjustable parameters was used and Grasshopper is available on request.

## Choose the lane first

Picking the wrong lane is the most common way to waste a round trip. **The lane order lives in
`../aimo/SKILL.md`, under *Lane precedence*.** Read it there; it is not restated here, because two
copies of a judgement rule drift and neither one announces it.

What is specific to this skill is the *shape* of the first rung. **Use a typed operation** for
anything the plugin already knows how to do — creating and modifying objects, querying the document,
layers, selection, analysis, booleans, curve/surface generation, viewport capture, undo/redo. When the
question is *what is in this document*, that rung is one composite investigation rather than a chain of
single-fact queries — see *Reading the scene before you decide* below.

> **Do not write C# for these.** A hand-written script for something that is already an operation is
> strictly worse: it compiles on every call, its parameters are unchecked until they hit RhinoCommon,
> and its failures arrive as a runtime stack trace instead of a stable error code.

Running a Rhino command macro and running RhinoScript Python are **not** on that list. They are
registered as operations, but their parameter surface is an arbitrary command and an arbitrary
interpreter — they are the third rung, not the first.

> **Pinned to a version that stopped existing?** An operation whose contract changes changes version
> with it, and the old one goes away — a name never carries two live versions. The refusal you get
> reads as *"there is no such operation"*; there is, you asked for a version that is gone. Only
> `describe_capabilities` knows which version is live, and its schema is also what tells you which
> parameters that version now requires.

Run `describe_capabilities` to see what exists — that call reflects the live registry and returns each
operation's exact name, version and parameter schema. **This file lists no operations**: a list here
would drift from what the plugin accepts, and you would not find out until a call failed.

> **Are you a different account than the router?** Then say so: `--pipe-user <account>`. The router's
> endpoint is named after the account it runs under, so a client running as anyone else derives a name
> nothing is listening on and gets *no such pipe*. **The flag picks which router to address and grants
> nothing** — the endpoint still admits only its owner, so naming an account you have no rights to
> gets you a refusal rather than access. The two failures read differently, and the difference is the
> diagnosis — the client reports them as different codes for exactly that reason. *No such pipe* means
> the name was wrong: check the router is running, and name its account if it is not yours. *Permission
> denied* means the name was **right** and your account is not on that endpoint's ACL: the only way
> through is to run the client as that account. No flag can substitute for being it.

Start by listing instances — the router never picks one for you, not even when only one Rhino is
open. From the second call onward, carry the `targetHandle` the first report gave you instead
(see Target Locking in `../aimo/SKILL.md`).

```bash
client="node skills/aimo/scripts/aimo-router-client.ts"
$client list-instances                                # → pick a hostInstanceId
host="<id from list-instances>"
agent="my-agent"   # stable across every call that shares a session; an empty one is refused

# 1. Read first. This is also how you learn the current TargetGeneration.
$client operation --host-instance-id "$host" --agent-id "$agent" \
  --operation describe_capabilities --operation-version 1.0.0 --parameters '{}'

# 2. Mutate, carrying the generation you just read.
$client operation --host-instance-id "$host" --agent-id "$agent" \
  --operation create_object --operation-version 1.1.0 \
  --expected-generation "<TargetInfo.TargetGeneration from step 1>" \
  --parameters '{"Kind":"Sphere","Origin":{"X":0,"Y":0,"Z":0},"Radius":5}'
```

`--agent-id` is load-bearing: it is refused when empty — a session with no agent identity
cannot be bound, so its `targetHandle` could never resume. `--expected-generation` may be omitted on hosts
from the 2026-10-13 release on, which run the write at the current generation; older hosts refuse a mutating
operation without it (`TargetGenerationMismatch`). `--conversation-id` is
not load-bearing: it is a trace-only attribution echoed on the report, and it never locks, reserves or
transfers a target, lease, queue slot or session.

The version is **exact** — there is no `latest` and no range. Asking for a version that does not
exist fails with a stable code rather than quietly running a different one; `describe_capabilities`
tells you which versions are live.

Writes need no `expectedGeneration`: Rhino runs one write per document at a time, and an omitted value runs at the
current generation. In the cloud session AiMo supplies it.

**Use the C# lane** when no operation covers the task, or when a person asked for C#: custom algorithms, iteration over
intermediate geometry, anything needing local state across steps. That is the rest of this document.

## Framing the shot you actually need

A screenshot is evidence, and evidence that does not show the thing under review proves nothing. When
the picture comes back wireframe, from the wrong angle, or framed on the whole model while the question
is about one corner, the thing to fix is the shot — not the geometry.

`prepare_viewport` is the controlled way to do that: display mode, projection and lens, camera
location/target/up, and framing onto a world bounding box, a set of objects, or the visible extents,
with an optional zoom factor. `get_display_state` tells you first what you are working with — every
viewport, which one is active, its current mode and camera, and **which display modes this host
actually has**, since those vary by Rhino version and by what the user has customised. Guessing a mode
name and finding out from a failure is the round trip worth skipping.

> **Do not reach for C# to move the camera.** It is the same trap as writing a script for a registered
> operation, with an extra edge: arbitrary code carries no trustworthy effect declaration, so a script
> that "only changes the view" is still treated as a possible design change. The controlled operation
> is what lets a display repair be recognised as a display repair.

Adjust the shot to the question. An overall view answers "is the massing right"; a corner detail needs
the camera near that corner and the frame on those objects, which is what the object-set framing is
for. Two different questions are two different shots, and taking the second one is cheaper than
arguing from a picture that cannot settle it.

`prepare_viewport` reports what it applied together with the before/after state of every viewport, so
you can check it changed the one you named and nothing else. A layout page refuses camera, projection
and framing rather than silently doing nothing. If the host predates these operations, say that the
capability is missing — do not substitute a script.

## Reading the scene before you decide

Before modelling you usually need several facts at once: what unit and tolerance this document is in,
which layers exist and how full they are, which objects match the description you were given, and what
those candidates are made of. `investigate_scene` answers that as **one read-only call** — document
facts, the layer table, objects aggregated by type/layer/material under as many as eight *named*
selectors, and, over whatever those selectors matched, materials and block instances, plus end-face
geometry for the profiles among the detailed candidates. It never writes, so it does not advance the
generation and takes no `expectedGeneration`.

Those last sections are computed **from the selector matches**, not from the whole document, so asking
for materials without a selector returns an empty result that is counted honestly as empty — truthful,
and useless. Say what you are looking at first.

The reason to reach for it instead of chaining the single-fact queries is not that it is shorter to
type. It is that the facts come back as **one observation**: one host traversal, one budget, and one
coverage statement for the whole set, so the counts you compare were read under the same conditions.
Assembling the same picture from separate calls gives you numbers taken at different moments, and
nothing in the results tells you which ones drifted.

**Read the coverage before you trust a number.** Every requested section returns its own `Matched` /
`Returned` / `Omitted` and `CompleteWithinQuery`. `Matched` is what the query hit; `Returned` is what
the budget let through, and the detail budget defaults to 64 objects — so they differ routinely, and
reading `Returned` as the population is how a bounded summary turns into a wrong conclusion. Facts the
document genuinely does not carry are listed in `Unknown` rather than returned as a plausible default,
and a section this version cannot answer comes back `unsupported` with a reason instead of failing the
call — the other sections are still valid. An empty `Layers` array does **not** mean the document has
no layers; it means you did not ask for them. `RequestedSections` is the only thing that says what was
actually queried.

**`LifecycleGeneration` is not a content revision, and the result admits it.** It advances only when
something wrote through the plugin, so an unchanged number is no proof that nobody edited the geometry
between two reads — which is why `ContentRevisionKnown` is `false` in this version. A snapshot you have
been holding while you reasoned needs re-verifying before you act on it, not because the operation is
unreliable but because it cannot see edits it did not cause.

**Budgets are a reason to ask twice, not to ask for everything.** The default with no `Sections` is
deliberately light — document plus layers — and the expensive reads must be requested. Start there,
then name selectors for the candidates that actually matter. `Profiles` is the one genuinely costly
section (it walks Brep faces, fits an axis and measures end faces) and is capped lower than the rest at
12 objects for that reason. Pulling every object's geometry into one call is not investigation; it is a
copy of the document into the context window, and it freezes the Rhino UI while it happens.

Each selector needs a **distinct `Key`**, which comes back on its findings unchanged — source and
target sets have to stay tellable apart, and matching by position goes wrong the moment a follow-up
reorders them. The selector's `Query` reuses the `query_objects` predicates, but `Page` inside it is
**refused**: the investigation budget is already the boundary, and a second one would make `Omitted`
unattributable. The published schema still shows that field — a known contract defect, not permission
to send it.

**On a host that does not have this operation.** Discovery is the only thing that answers that
question: `describe_capabilities` reflects the live registry, so `investigate_scene` is either in its
answer or it is not — an older plugin simply never registered it. When it is absent, fall back to the
fine-grained read-only operations (document summary, layer listing, object query) and keep the fallback
bounded the same way: page the query, name the predicates you mean instead of filtering the result
yourself, and say which parts you did not read. Do **not** fall through to the C# lane or to a script
for it. A missing composite operation changes how many calls the investigation costs; it does not
change which rung it belongs on.

## Runtime Prerequisites

- `Rhino` and `AiMo.Rhino` plugin must already be running.
- No manual session setup required — the router opens the control session for you.

## What a mutating operation returns

`Effects` reports exactly what changed: `CreatedIds` / `CreatedCount` and `DeletedIds` / `DeletedCount`.
Counts are exact; id lists are capped at 256 entries with a `…Truncated` flag. **Modified objects are
not reported** — an in-place edit appears as neither created nor deleted, so read the operation's own
payload for what it touched.

`UndoInfo.Complete` is always `false` in this release. A failed operation is rolled back, but do not
assume the rollback was total: `Effects` is computed *after* the rollback, so whatever it still lists
is genuinely left in the document.

A run that wrote something and then failed **still advances the generation**. Re-read it after any
failure rather than reusing the one you held.

## Three reasons an object is not on screen

`describe_capabilities` gives you every field's type; it cannot tell you that these are separate
mechanisms. Collapsing them is the most common way to misread a real drawing.

- `Visible` is **effective** — the object is not hidden *and* its layer is on. `Layer.IsVisible`
  already accounts for ancestor layers, so a child of a closed parent reads `false`.
- `HiddenByLayer` says the object itself is fine and the layer is what is hiding it.
- `InBlockDefinition` means the object is **content of a block definition**, not something placed in
  the scene. It is not hidden; it was never on screen to begin with.

`ObjectCount` counts every object in the table, block content included. `VisibleObjectCount` is what
you could actually see. On a real drawing these differ by an order of magnitude — one 15540-object
file has 2257 objects living inside block definitions and only 1367 visible in the scene. Reading the
total as "things I can look at" is wrong on almost every production file.

`query_objects` has an independent predicate per mechanism (`Visible`, `Locked`, `InBlockDefinition`,
`IsBlockInstance`, `InGroup`). Ask for what you mean rather than filtering the result yourself.

## User strings

Keys are **case-insensitive** and the first spelling written wins: set `KeyCase` then `keycase` and
you have one key still spelled `KeyCase` holding the second value.

An **empty value is refused at binding time**. The host stores nothing for it, so accepting it would
report success while writing nothing. A single space is a fine value; only `""` is special. To remove
a key use `DeleteUserStrings` — `null` keeps meaning "leave this field alone" everywhere in a patch.

## Script Contract

- Do not import Grasshopper/GH_IO namespaces or access Grasshopper through reflection in the Rhino lane; use GH native operations for GH state and the GhCode lane for GH code.

- One root-level class: `public class Script_Instance : CSharpScriptInstance`
- Entrypoint: `public override ScriptReturnValue Main()`
- No `namespace` wrapping (file-scoped or block-scoped)
- Return validation-friendly types: `bool`, `int`, `double`, `string`

### Minimal Shape

```csharp
using AiMoCore;

public class Script_Instance : CSharpScriptInstance
{
    public override ScriptReturnValue Main()
    {
        Print("hello from AiMo.Rhino");
        return true;
    }
}
```

## Script API Surface

### Bake Helpers

| Signature | Returns | Notes |
|-----------|---------|-------|
| `Bake(geometry, attributes?)` | `Guid` | Single geometry |
| `Bake(geometrySequence)` | `Guid[]` | Collection |
| `Bake(geometrySequence, attributesSequence)` | `Guid[]` | Matched counts |
| `Bake(text, Point3d, height?, attributes?)` | — | TextDot |
| `Bake(text, Plane, height?, attributes?)` | — | Text3d |

Supported geometry: `Point3d`, `Line`, `Box`, `Circle`, `Arc`, `Ellipse`, `Cone`, `Rectangle3d`, `Polyline`, `Cylinder`, `Sphere`, `GeometryBase`, `RhinoObject`, `Text3d`, etc.

### Preview Helpers

Call `Show(...)`, not `Preview(...)`:

| Signature | Notes |
|-----------|-------|
| `Show(geometry)` / `Show(geometry, color)` | Single geometry |
| `Show(geometries)` / `Show(geometries, color)` | Collection |
| `Show(vector, from)` / `Show(vector, from, color)` | Vector arrow |
| `Show(text, Point3d, height?, color?)` | Text dot |
| `Show(text, Plane, height?, color?)` | Text 3d |
| `ClearShow()` | Clear preview buffer |
| `Redraw()` / `RedrawAll()` | Refresh views |

## Command

Runs go to the resident router. **Pick the instance first** — the router never picks one for you,
not even when only one is online:

```bash
node skills/aimo/scripts/aimo-router-client.ts list-instances
node skills/aimo/scripts/aimo-router-client.ts execute \
  --host-instance-id "<id from list-instances>" --agent-id "my-agent" --code "<C# source>"
```

Once a run returns a `targetHandle`, pass it back as `--target-ref` on every later call: it resumes
the same session and the same document, and it is the only thing that survives the router restarting.
**Carry the same `--agent-id` on those later calls too** — resume resolves the binding by
`(ControlSessionId, AgentId)`, so a handle presented under a different agent will not resolve.
`--conversation-id` plays no part in that: it is trace-only, and another conversation with the same
`--agent-id` can use the same handle and the same document.

`aimo-router-client.ts` and `aimo_router_client.py` are runnable references for the same
contract, kept identical by a cross-language guard — read whichever you will call rather than
reinventing the framing. Prefer the TypeScript one from a program: its result is a value, not
terminal text, which is what lets a viewport capture come back whole.

## Failure Handling

A run yields **exactly one** terminal `ExecutionReport`. Read its `ErrorCode` — the stable,
machine-readable one — never the sentence next to it.

**Fail-fast**: a failed run is terminal. Report the `ErrorCode` and stop — never retry with a
mutated script, never edit the local `.cs` as a workaround, never reuse a previous result.

The code set is not listed here: it is published machine-readably by the router
(`AiMo.Router.exe --wire-spec`), and a guard test keeps that publication honest. A copy in prose is a
copy that goes stale while still reading as authoritative. See `../aimo/SKILL.md` for what the four
code families mean and which one demands which response.

## Undo

Each run is wrapped in one Rhino undo record (`undoPolicy: "per-run"`), so a whole skill run
undoes in a single step. If the runtime cannot guarantee that, the report says so via
`UndoInfo.Complete = false`.

## Testing in a separate document first (optional)

When you are unsure how code will behave — experimental logic, batch edits, deletes or replacements, or freshly generated code on many objects — you may test it in a separate document before running it on the user's document. This is your judgement, not a required step: small, well-understood changes run directly on the user's document. Not available inside a design-workflow node, which is fixed to its accepted document.

- Copy only what the test needs: the objects the code reads or changes, with their layers. Never copy the whole document.
- Where to test:
  - **Headless document** (`RhinoDoc.CreateHeadless(null)`), created and disposed inside one script. Invisible and fast; no window, no viewport, so check geometry results (counts, validity, bounds) rather than images. RhinoCommon does not carry layers across documents: add a layer with the same full path to the headless document first, then add each copied geometry with attributes pointing at that layer.
  - **Another Rhino instance that is already open** and discovered as a separate host instance: a fully independent visible document where observed operations, including viewport capture, work. AiMo cannot start Rhino; with only one instance open, use a headless document or run directly.
- Never use `new_document` or `open_document` on the user's Rhino instance for testing: they replace the document the user is working in.
- Write the logic once as a function that takes the target document; call it with the test document, and later with the user's document. During the test write only through that document object — not `RhinoDoc.ActiveDoc`, and not `Bake`/`Show`, which are bound to the user's document.
- A headless test runs as an ordinary execution on the user's document target, with the usual edit-permission and review rules. Its effect report counts only object changes in the user's document: when `CountsReliable` is true it should show none, and if it shows any, stop and report it like an unexpected write. Layers and views are not observed, so zero counts do not prove the user's document is untouched — create layers only through the headless document object.
- Nothing is merged back. If the test looks right, run the code on the user's document as a normal execution. A test execution is not delivery evidence.
- Dispose the headless document in the same script and never save a test document.

## Boundaries

- No Grasshopper routing in this skill.
- Rhino + AiMo.Rhino must be running, **with a document open**, before invocation.
  A session refuses to start with no open document (`TargetDocumentNotFound`) rather than
  picking one for you.
