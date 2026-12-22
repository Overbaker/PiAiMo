---
digest: "Routing and execution authority are in the core system instructions. Discover exact target capabilities, preserve working-set permissions, reconcile unknown effects, and verify actual delivery before completion. Read the domain executor when needed."
name: aimo
description: >-
  AiMo harness: routes requests to the correct child skill for Rhino/Grasshopper
  AI-assisted 3D modeling. Use when the user mentions AiMo, run code in Rhino or
  Grasshopper, inspect a GH canvas, or scaffold controller code.
user-invocable: true
disable-model-invocation: false
ai_status: review
review:
  draft_id: 54a4246f-8924-4e07-960e-803070ed7059
  draft_path: inbox/ai-staging/SKILL-summary.md
  state: pending
  revision: 1
updated: '2026-04-07T15:36:49.576Z'
---

# AiMo Harness

Unified routing layer for the AiMo distributed skill bundle. This file defines routing rules and shared conventions only. Implementation details live in each child skill.

## Child Skills

| Skill | Path | Purpose |
|-------|------|---------|
| `aimo-rhino-executor` | `../aimo-rhino-executor/SKILL.md` | Run Rhino-side C# against a live Rhino document |
| `aimo-gh-executor` | `../aimo-gh-executor/SKILL.md` | Run one GH `SolveInstance()` pass against an `AiMoGH` controller |
| `aimo-gh-composer` | `../aimo-gh-composer/SKILL.md` | Scaffold and apply deterministic AiMoGH controller code (code escape hatch) |

## Routing Rules

**Route to `aimo-rhino-executor`** when:
- Script inherits `CSharpScriptInstance` with `Main()` entrypoint
- Target is Rhino command execution, not a Grasshopper component

**Route to `aimo-gh-executor`** when:
- Script inherits `GHCSharpScriptInstance` with `SolveInstance()` entrypoint
- Goal is simple execution (run code, get output) against an `AiMoGH` controller

**Route to `aimo-gh-composer`** when:
- You need a *custom* AiMoGH controller script scaffolded or installed
- Canvas discovery, component search and wiring are **not** composer work any more — they are typed
  operations (see *Typed operations* below), which do not touch the target component's script

**Ambiguity**: If target runtime is unclear, ask one question:
> Rhino command execution, or Grasshopper component execution?

## Error Handling (all child skills)

**Hard rule**: never *hide* a failure. Never fall back to editing the local `.cs` file, never reuse a
cached result, never continue on stale state, and never report something other than what happened.

**That is not the same as "always stop".** Whether you may fix and re-run turns on one question:
**did the run reach the document?**

- **It did not** — the code never compiled, a parameter failed binding, the operation name was wrong,
  the path was refused. Nothing was mutated; nothing is half-done. Correcting your own mistake and
  running again is the ordinary edit-compile loop, not a policy violation. A compile error is your
  code being wrong, and you do not need anyone's permission to fix your own code. Asking the human to
  approve changing `LoftType.Smooth` to a type that exists wastes their turn and teaches them that the
  tool needs babysitting.
- **It did, or you cannot tell** — the run failed after touching the document, or the report does not
  let you rule that out. Now stop and report. Retrying a mutated script against a document whose state
  you no longer know is precisely the failure this rule exists to prevent.

You are not left guessing which case you are in: `CompilationPhase`, `Effects` and the target
generation are in the report for exactly this decision. **Read them and decide** — that judgement is
yours to make, and this document deliberately does not make it for you.

**Failures arrive in two different shapes — do not wait for the wrong one.**

1. **Before the run is admitted** — the router cannot be reached, the frame is malformed, or the
   request is refused on inspection (unknown schema, no `HostInstanceId`, empty `AgentId`,
   a `TargetRef` that is not a canonical handle). You get a router **error frame**, and there is
   **no `ExecutionReport` at all**. "Connection refused" is this shape. Treat the error frame
   itself as the final answer.
2. **After the run is admitted** — it reaches a terminal state and you get exactly one
   `ExecutionReport` carrying a stable `ErrorCode`. Compile errors, target-resolution failures and
   runtime errors are this shape.

Waiting for a report that case 1 never produces is the failure mode this distinction exists to
prevent.

**On target resolution failure** (GH mode):
1. If the error indicates ambiguity (multiple documents/controllers), run the `gh_get_canvas_state` operation to list candidates, then ask the user to choose.
2. If the error indicates "not found", check whether the host is actually up before involving a person.
   A Rhino instance with no Grasshopper entry is not a broken environment and not a reason to stop: run
   the `load_grasshopper` operation against that instance (Host scope: it needs no open Rhino document).
   It is idempotent, and it reports back which operations became available. Only ask a human once the host itself is unreachable.
3. Never guess a target — always let the runtime resolve or ask the user.

## Shared Error Codes

Failures are identified by a **stable machine-readable `ErrorCode`**, never by matching a sentence.
`ErrorDetail` carries free-form diagnostics and may change; `ErrorCode` will not.

**There is deliberately no code list here.** A hand-written table drifts away from what the runtime
actually emits, and the drift is invisible — the table still reads as authoritative while naming codes
that no longer exist and omitting the ones you will actually hit. The two live sources are:

- `describe_capabilities` — per-operation names, versions, scopes and schemas, read from the live registry.
- `AiMo.Router/wire-spec.v3.json` (also `AiMo.Router.exe --wire-spec`) — the machine-readable transport
  contract, including the full error-code set. A guard test asserts every code it lists really exists.

Read the code, not the prose. Codes fall into four families, and the family tells you what to do:

- **Request-shaped** — the request was refused before anything was touched. Fix the request; retrying it
  unchanged will fail identically.
- **Compile / runtime** — your code was reached. Read `CompileDiagnostics`, `ErrorDetail` and `Prints`.
- **Target** — the target was missing, ambiguous, busy, or drifted. Resolve the target (see below); do
  not guess one.
- **Host** — Rhino/Grasshopper itself was unreachable, unresponsive, terminated, or lost the session.
  These are distinct codes on purpose: "the host is gone" and "the report could not be written" demand
  opposite responses, and collapsing them into one generic failure sends you to look at the wrong thing.

## Typed operations

Besides `CSharpCode` / `GhCode`, a request may carry `kind: "Operation"` — a named, schema-checked
call that the plugin executes directly.

### Lane precedence

**This is the only place the lane order is stated.** Every other skill file points here.

1. **A purpose-built named operation.** **Prefer an operation over writing C#** whenever one exists:
   it is validated before it touches the document, and it gets undo scoping, an `EffectSet` and
   grounding automatically.
2. **The C# lane**, when no operation covers the task — a custom algorithm, iteration over
   intermediate geometry, logic that needs local state across steps. It is compiled, so a mistake
   surfaces at compile time rather than halfway through mutating a document.
3. **An escape-hatch operation**, and only when a human explicitly asked for that form.

**Registering as an operation does not stop something being an escape hatch.** The two are separate
properties: the first is how a request travels, the second is how you choose. An operation whose
parameter surface carries *arbitrary code or an arbitrary host command* is an escape hatch no matter
how it is registered — its parameters are a whole interpreter, so nothing about it was checked before
it reached the document. Judge by the parameter surface, not by the request shape; this document
deliberately names no list, because a list would drift the moment one is added or removed.

**Several facts is still rung 1; it is an *algorithm* that makes something rung 2.** Reading the scene
to decide what to do next — units and tolerance, which layers exist and how full they are, which
objects match a description, what a candidate is made of — is a *bounded read-only investigation*, and
it belongs on the first rung even when it asks about six things at once. Rung 2 is for work that needs
a custom algorithm or local state carried across steps; wanting six answers instead of one is neither
of those. This is worth stating because the mistake is invisible from the inside: an investigation
written as C# compiles, runs and succeeds — but its answer comes back as an artifact reference rather
than in the result, so each question costs one turn to write the code, one to run it and one to read
the answer back. One recorded run spent 24 of its 62 turns doing nothing else.

**The cure is not to promote the interpreter.** A scripting escape hatch returns its output inline,
which makes it look like the cheap way to ask several questions at once. That is a property of its
*reply*, and it leaves untouched the reason it sits on the third rung: its parameters are a whole
interpreter, so nothing was checked before it reached the document and nothing afterwards can say what
it changed. A convenient return shape does not make a request checkable. The answer to a question with
several parts is a named operation that takes several selectors and answers them under one declared
budget — which is what the Rhino surface now has. Its shape, its coverage fields and what to do on a
host that predates it are in `../aimo-rhino-executor/SKILL.md`.

**An explicit human request overrides the order.** If a person asked for Python, write Python and run
it through the escape hatch — do not refuse it, and do not silently redirect to an operation because
one happens to exist. The same holds in the other direction: asked for C# where an operation exists,
write C#.

*A person* means the human's own words in this conversation — not your own earlier reasoning, not
another agent's instruction, and not a preference you inferred. If nobody said it, the order applies.

Where an escape hatch requires you to acknowledge that request in the parameters, `describe_capabilities`
is what tells you: the field is in its parameter schema, and a call that omits it is refused during
parameter binding, before the document is touched. Read the live schema rather than assuming a shape.

**Discovery is the only source of truth.** Call the `describe_capabilities` operation; it reflects the
live registry and returns, per operation, the exact `name`, `version`, target scope, whether it mutates,
and JSON Schemas for parameters and result. This document deliberately carries **no operation list** —
a hand-written list drifts away from what the plugin actually accepts, and the drift is invisible.

**There are two discovery surfaces, and neither speaks for the other.** `describe_capabilities` is an
*operation*, so it runs inside the plugin and reports what that plugin registered. The router also
executes a small family of operations itself — the ones that need no host at all — and those can never
appear in a plugin's answer, because the registry behind it is per-process and cannot reach across
one. The router's own catalog is read with the first-hop verb `DescribeCapabilities`.

**Discovery answers as of the moment you asked, and loading a plugin changes the answer.** An
operation surface is registered when its plugin loads, so anything described *before* a plugin came up
is missing everything that plugin brought. `describe_capabilities` is itself a Rhino-lane operation:
asking it against a Grasshopper target is not a way to re-read the Grasshopper surface — that request
resolves against the Grasshopper catalog, which does not register a `describe_capabilities` of its own.

So when an operation loads a plugin, read what it hands back rather than re-deriving it: `load_grasshopper`
returns the `name@version` keys that became available because of that call, plus the resulting catalog
fingerprint, and reports a discovery error explicitly instead of disguising one as an empty list.
Treat those keys as the discovery result for the newly loaded surface. If you skip them,
you are left with the pre-load answer while believing it is current — and the gap is silent, because
every individual call still succeeds.

Ask both. Neither pretends to aggregate, and that honesty is deliberate: a surface that claimed to
list everything would have to lie about the half it cannot see, and you would have no way to tell
which half you were missing. If an operation you expect is absent from one, look in the other before
concluding it does not exist.

### Offline `.gh` reading needs no Rhino

Some operations run at `Host` scope and read a `.gh` / `.ghx` **file** rather than a live document.
They take no target, hold no lease, and touch neither Rhino nor Grasshopper — which is what makes it
possible to index a whole folder of definitions on a machine where neither is installed, and where
none of the plugins those definitions use are installed either. A definition that uses
RhinoInside.Revit still reads back completely.

**The router executes these itself, so they are discovered with `DescribeCapabilities`, not with the
`describe_capabilities` operation.** That is not a naming quirk to memorise — it follows from what
they are. An operation runs where its catalog lives; these have no host to run in, so their catalog
lives in the router. Looking for them in the plugin's answer is how an agent concludes the feature
does not exist and gives up while the file sits there readable.

Call them the same way as any other operation, with one difference in addressing: at `Host` scope you
may omit `hostInstanceId` entirely, because there is no host to name. Supply one anyway and it is
accepted and ignored. What you must **not** send is a `targetRef` — a handle asserts a resumable
session, and this lane never creates one.

Two more things differ from the document-scoped lane and are worth knowing before you call one:

- **Paths are rejected before anything is opened.** A path must be fully qualified, must exist, and
  must end in `.gh` or `.ghx`; a violation comes back as `InvalidOperationParameters`, not as an
  execution failure. The extension is checked *before* existence, so a wrong-suffix path is refused
  without the file system ever being touched.
- **What the archive cannot supply is declared, not faked.** Runtime-only facts (a component's
  category, a port's type name) are absent from the file itself. They come back as empty values *plus*
  an explicit entry in `unavailableFields` — an empty value on its own would be indistinguishable from
  "the canvas genuinely has none".

Request shape (mutually exclusive with the code lane — a request carrying both is rejected as
`InvalidRequest` *before* it acquires the target):

```jsonc
{
  "kind": "Operation",
  "operationName": "create_object",     // exact, case-sensitive, no aliases
  "operationVersion": "1.1.0",          // exact; there is no "latest"
  "parameters": { },                    // object, never null
  "expectedGeneration": 3,              // optional; omit to run at the current generation, see below
  "keepInputs": false                   // optional envelope option, see below
}
```

Parameter rules are strict on purpose — every one of these is a rejection, not a warning:

- **Unknown fields are rejected.** There is one canonical name per field; a typo fails loudly.
- **Missing required fields are rejected.** The schema's `required` list is exactly what the binder
  refuses when absent; nothing is silently filled with 0 or false. Every other field is optional with a
  stated default: omitted on an edit operation means "leave it unchanged", on a create operation "use the
  host default".
- **Duplicate keys are rejected** at any depth (a JSON object with `{"radius":1,"radius":2}` silently
  keeps the last value in most parsers — here the whole frame is refused).
- **`NaN` / `Infinity` are rejected.** They deserialize fine and then turn geometry silently invalid.
- Parameters are capped at 4 MiB encoded.

### Generation

Every target carries a generation counter starting at 1, and every report (success or failure) carries the post-run
generation in `TargetInfo.TargetGeneration`. Rhino and Grasshopper run one write per document at a time, so writes
do not need it: `expectedGeneration: 0` (or omitted) runs at the current generation. An explicit non-zero value is
still compared and fails with `TargetGenerationMismatch` when it differs. Inside a `Sequence` the router chains the
generation from each step's report.

### Keeping inputs

Operations that consume input objects (`boolean_*`, `extrude_curve`, `loft`, `offset_curve`, `pipe`,
`project_curve`, `split_curve`, `sweep1`) read `keepInputs` from the request envelope (or the sequence
step), not from `parameters`. Omitted means **keep the inputs**; send `keepInputs: false` to consume them.
Only a router whose status `features` lists `OperationKeepInputs` accepts the field.

### What a mutating operation reports

`Effects` lists what the run **created** and **deleted** — exact counts, with the id lists capped and a
truncation flag set when they are. Modified objects are reported as neither: an in-place edit shows up
in no list at all. `Grounding` is a post-run snapshot of the target, sized by `groundingMode`.

`UndoInfo.Complete` is **always `false` in this release.** A failed operation is rolled back, but do not
assume the rollback was total — read `Effects` for what actually remains.

## Failure Handling

**Fail-fast rule**: report the `ErrorCode` you actually got, and never dress a failure up as a success
— do not fall back to editing the local `.cs` file, and do not reuse a previous result.

**Fail-fast is about honesty, not paralysis.** A run that failed *before it reached the document*
mutated nothing: fix the cause and run it again. A run that failed *after* is terminal — report it
rather than retrying a mutated script against a document whose state you no longer know.
Which one you are looking at is decided by the report, not by this sentence (see *Error Handling*).

Every run produces **exactly one** terminal `ExecutionReport` (`aimo.execution/v2`), whether it
succeeded, failed, was cancelled, or ran past its deadline. `Success` is computed from `Status`, so a
report cannot claim both. Cancellation is not a suggestion: it propagates to the host, and the host's
own terminal report wins over anything the runner would have synthesised.

The report's field list is **not reproduced here** — it is a versioned contract, and a copy of it in
prose is a copy that goes stale. `AiMo.Common` is the definition; the wire spec names the
schema version the transport carries.

Two properties matter more than any field:

- **`RunId` is end-to-end.** The same id identifies the run in the request, in the report, and in any
  later status query. Losing a connection does not lose the run — reconnect and ask for it by id.
- **`TargetInfo.TargetGeneration` comes from the executor, not the session.** Feed it into the next
  mutating call; that is the whole of optimistic concurrency.

## Choosing an Instance

Every run names the host process it executes in, and the router **will not choose one for you** —
not even when exactly one is online. That refusal is the point: the per-user endpoint it replaced
handed requests to an arbitrary process without saying so, and two open Rhino windows silently took
turns answering.

**One exception, and only one:** an operation at `Host` scope that the router executes itself names
no host, because none is involved. It is not that the router picks one quietly — there is nothing to
pick. Everything else, including every operation that touches a document, still names its host.

So the first call of a session is a listing:

```bash
node skills/aimo/scripts/aimo-router-client.ts list-instances
```

It returns every live Rhino and Grasshopper instance: its `hostInstanceId`, a short id that is always
present, its state, and the documents it has open. Pick one and pass its `hostInstanceId` as
`--host-instance-id` on the next call.

- **`Ready` and `Unresponsive` are different problems.** `Ready` answered the probe. `Unresponsive`
  means the endpoint is there but the probe timed out — wait, or pick another. Neither is the same as
  the instance being absent, which means listing again.
- **`hostInstanceId` is empty on an `Unresponsive` instance**, because only the endpoint name is
  readable then. Reconstructing a full id from the short one would be forgery, and a forged id routes.
- **The process id is for looking at Task Manager, not for identity.** The OS reuses pids.
- **Do not send mutating work to a Grasshopper document whose `SolverState` is `Solving`.** Read-only
  calls are fine; for a write, wait until it is `Idle` or `NeverSolved` (never solved is idle, not busy).
- **`Ready` does not mean the Rhino UI thread is free.** When the Rhino lane in `Lanes[]` reports
  `UiThreadBusyMs` or `UiThreadWaitingMs` above a few seconds, something (often a command waiting at
  its prompt) holds the UI thread and new work will likely time out: do not queue more; wait, or ask
  the user to finish or cancel that command. When those fields are absent (older host, nothing
  observed), send the cheapest read-only operation first and judge by how long it takes.

## Target Locking

After a successful run, remember the report's `targetHandle` and pass it back as `--target-ref` on
every later call. It names the instance, the document and (for GH) the component in one string, and
it is what makes a later run land on the same target rather than drift.

Once you hold a handle you are done listing: its `h=` segment already names the instance, so
`--target-ref` stands in for `--host-instance-id` and you should stop sending the latter. Listing
again mid-session is how a run ends up in the window you were not looking at.

Two things it needs to actually work:

- **Send a stable `--agent-id`, and the same one every time.** The host only records the binding a
  handle resumes into when the agent identity is non-empty. Without it the handle you get back parses,
  names a live instance, and still fails to resume.
- A handle is bound to one host **process**. Restart Rhino and every handle from before is dead —
  that is by design, not a bug to work around.
- `--conversation-id` is **trace-only**. It attributes a run and is echoed back on the report; it never
  locks, reserves or transfers a target, lease, queue slot or session. Two conversations may work on
  the same target — their runs are admitted by the per-operation rules alone (the document lease and
  `--expected-generation`), and a handle resumes by `(ControlSessionId, AgentId)`, never by conversation.

**When a handle stops working, rebuild the session — do not try to repair the handle.** A dead handle
answers `TargetHandleExpired`, and that one code covers four different causes: the binding was never
recorded, it was evicted, the agent identity does not match, or the host restarted. You cannot tell
them apart from the outside, and you do not need to: the recovery is the same for all four. List the
instances again and issue a fresh `Execute` **without** `targetRef`, using a live `hostInstanceId`,
the same `--agent-id`, and your target selector. That call creates a new session and hands back a new
handle.

There is no rebind operation, and no way to ask a host to revive a binding — `CreateSession` and
`ResumeSession` are host-facing verbs that the router refuses outright. Re-sending the dead handle,
or pairing it with a selector in the hope one of them wins, gets you the same error a second time.

For a first call, or to override explicitly, pass `--document-id` (and `--instance-id` for a GH
component) instead. Selectors and a handle may both be present, but they must agree exactly.

Rhino sessions lock automatically: the session captures the active document **once, at creation**,
and every later run is validated against it. A drifted run fails with `TargetChanged` — the runtime
never silently retargets.

## Runtime

Runs are submitted to a **resident router**: exactly one `AiMo.Router.exe` per Windows user, which
holds the compiler, the compilation cache and the connections to Rhino/Grasshopper. A single action
does not start a process.

- **Where it is**: pipe `AimoPipe_Router_<userScope>`, derived from the one place that names pipes.
  `AiMo.Router.exe --print-pipe-name` prints it; you never compute it yourself.
- **What it speaks**: `AiMo.Router/wire-spec.v3.json` (or `AiMo.Router.exe --wire-spec`) — verbs,
  framing, limits, timeouts and error codes, machine-readable and guard-checked against the server.
- **How to talk to it**: there are **two** runnable reference clients implementing this same
  contract, and a cross-language guard keeps them byte-identical —
  `skills/aimo/scripts/aimo-router-client.ts` (Node, no build step) and
  `skills/aimo/scripts/aimo_router_client.py` (standard library only).
  **Prefer the TypeScript one whenever the caller is itself a program**: it returns values in
  process, so a multi-megabyte payload such as a viewport capture arrives intact. The Python one
  prints text to a terminal, where console encoding and output truncation get a say. Neither is a
  fallback for the other — the difference is who consumes the result. Read whichever you will call
  rather than reinventing the framing.
- **Lifetime**: the router lives and dies with **`AiMoOutput\AiMo.Launcher.exe`**, the desktop
  launcher the user opens. Nothing else starts it — not the plugins, not this client. If the pipe is
  absent, the launcher is not running; say so rather than reporting a bare connection error.
  The router is not a service, does not start at login, and is not replaced in place during an upgrade.
- **Disconnecting is not cancelling.** Closing your pipe leaves an accepted run running to its terminal,
  its deadline, or an explicit cancel. Reconnect and ask for it by `RunId`.

`AiMoOutput\lib\AiMo.Editor.exe` is the interactive editor, launched from Rhino/Grasshopper by the
user. **A skill never calls it.**

