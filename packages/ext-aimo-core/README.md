# AiMo core skeleton

`createAimoCore(host)` selects seven tool registrations and wraps Pi's native `read`.
Install Pi's `CodingTools` separately and select `[aimoCore, CodingTools]` explicitly;
this offers the eleven core tools regardless of registry installation order.
The exported `manifest` supplies the composition layer's name, version and order.

All `aimoDocuments` tokens correspond to `HostApi.AimoDocuments`. The D7 database
pair checkpoint is session scoped, matching the Durable host's existing token.
The other tokens are conversation scoped and forks reset them, so the host must admit each fork afresh.
The L0 bridge must initialize `IdentityDoc` with the application's conversation
identity, `PromptContextDoc` with the committed snapshot payload and published
bundle, and `ScopeDoc` with the accepted scope. Uninitialized identity fails closed.
`PromptContextDoc.snapshotId` must match `aimo.snapshot.snapshotId`; the renderer
withholds mismatched snapshot targets and marks that section partial.

`renderCoreSections(documents)` returns the seven ordered section bodies and their
complete JSONL page files. Before committing the prompt documents, the snapshot
publisher must materialize these page outputs under the read-only host mount and
set `pageRoot` to that mounted snapshot's directory. `/aimo/host/context` is the
default page directory; the unresolved page uses this stable directory because
that section changes only with the unresolved set. Entire rows spill to pages,
including oversized target identities; references, incarnations, generations and
scope roles are never cut. Conversation `instructions` remain owned by Durable
and their 2 KiB limit must be applied at host configuration admission.

Pi Durable 1.4.0 requires section registry keys to match
`/^[a-z][a-z0-9_-]*$/`. The extension therefore registers `aimo_identity`, etc.,
with `tag: false` and renders the specified `<aimo.identity>`, etc. tags itself.
The public rendering API and byte budgets use the design's dotted names.

The artifact wrapper delegates every artifact read to `host.artifacts.read` and
preserves its content blocks and artifact reference. L0 owns per-call authorization,
path validation, symlink confinement, image decoding and parent-read evidence.
Non-artifact reads retain native arguments and diagnostics. The sandbox must not
mount artifact bytes; the wrapper does not provide bash/write/edit confinement.

The skill publisher adds `agent-skills/manifest.json` and
`agent-skills/<bundleHash>/<skill>/SKILL.md` with relative resource links alongside
the unchanged legacy outputs. Mount the hash directory at
`/aimo/skills/<bundleHash>`. The default bundle has no OpenSpec files; publish with
`--formal-specs` only for opted-in projects and commit `workspace.formalSpecs: true`
to advertise those skills. The flag never changes the legacy manifest.

This phase delegates AiMo tools to L0 without adding tracker tasks, receipt
placement, question suspension or scope approval semantics. `aimo_complete` uses
an empty delivery callback pending task 5.6, so this skeleton is not a production
delivery transaction. Mutating tools retain Durable's unsafe replay default until
their later journal implementations land. `codemode` returns an explicit sandbox
error pending tasks 6.1–6.3. Core removal validation belongs to the host's profile
configuration boundary (task 7.2), which is outside this package's extension API.

Catalog exposure is a projection of `host.snapshot.read` and its committed schema
pages. It never calls build, refresh, page discovery or a device discovery API.
Stable operation ids are `<source>/<targetKind>/<scope>/<name>@<version>`.
`codemode` exposes `aimo.operations.search(query, limit)` (1–20 results, default
20) and `aimo.operations.call(operationId, target, args)`. Search returns typed
parameter/receipt declarations, schema paths and target bindings. Pass a returned
`target` including `targetRef`, `profileKey`, `catalogHash` and `exposureVersion`;
`args` contains `parameters`, optional `expectedGeneration`/`afterReceipt` and
`managedOutput`. The returned execution id still requires `aimo_execution` to
wait/reconcile. The sandbox's declaration budget remains 3000 estimated tokens,
independent of catalog size. Operation calls share the normal inner journal,
64-attempt limit, eight-call concurrency and `aimo_execute` admission.

`createAimoCore(host, { codingTools, exposure: { version, deferred } })` adds
`aimo_operations` only when deferred ids are configured. Pi's `control.addTools`
accepts existing registration names, so each deferred id has a registered template
wrapper. Search returns its `toolName` and exact catalog/version-bound target
descriptors and persists activation in `aimo.exposure_bindings`. The wrapper
requires those descriptors; neither an old descriptor nor an old operation id is
silently retargeted. Catalog selections are also persisted in tool memos and
passed to L0 for revalidation at preparation, admission and allocation. They
restrict selection without changing ledger identity or granting authority.

Hosts opting into deferred exposure must call durable-host's
`initializeDeferredTools` from the Harness creation callback and
`initializeExistingDeferredTools` before resume, as `openExecutionHost` does.
This hides unactivated registrations, preserves activations across restart and
hides copied wrappers for fresh forks. The default profile still offers exactly
the eleven core tools; opted-in deferred settings add the search tool, then only
searched wrappers. Exposure setting changes require restart, with a new version
for a new projection.
