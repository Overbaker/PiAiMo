# Execution runtime integration

`apps/cloud/src/durable/runtime.ts` exports `startDurableRuntime(options)`. It mounts
`createSessionHostServices`, registers `aimo.host-execution`, repairs ledger links
at startup and every 30 seconds, recovers receipts and interrupted stops, and starts
the outboxes. Its returned `close()` is idempotent and joins an outstanding outbox
drain before closing the Harness and releasing the owner lock.

The runtime's bootstrap adapter opens a paused Harness using the existing lock,
storage adapter and missing-definition guard. The existing `startDurableHost`
resumes immediately, so it cannot provide the required mount/reconcile/recover
barrier. Both bootstraps stay in `packages/durable-host`; the adapter also installs
the L0 environment factory and error reporter. The default environment bridge reads
`aimo.identity` and calls `HostApi.environment` for every preparation/tool call.
The cloud caller supplies a full Pi `ExecutionEnv`, with the conversation's id.

## R/main wiring

- Call `startDurableRuntime` once with the configured models, storage/lock paths,
  extension factory and existing session/snapshot/interaction services. Supply the
  persisted logical-conversation-id to Durable numeric-id resolver. Pass the same
  session host gate to P through `interactions({ harness, gate, host })`. This
  factory creates the interaction delegates before scheduling resumes; `host()`
  resolves the completed L0 API at call time. The returned `services.gate` is
  available to authorized routes afterward.
- Bind `runForTask` to an authorized persisted web run before ledger execution
  creation. Runtime task ids are not web run ids. Commit `aimo.identity` and the
  snapshot in conversation creation before the first submission.
- After endpoint authorization, submit user inputs through `runtime.receipts.submit`
  and stop through `runtime.stop`. Neither stops background trackers nor cancels
  executions. Explicit execution cancellation uses `runtime.host.executions.cancel`.
- Call `runtime.recordGatewaySettlement(record)` **inside the existing gateway
  result transaction**, after result validation and before acknowledging
  `result.stored`. This persists the execution result, immutable revision receipt
  and notification outbox together. It ignores legacy execution ids and wakes
  settlement waiters after the synchronous transaction. The polling drain repairs
  old records but is not a replacement for this transaction callback. Gateway and
  session callback ownership excluded editing their result handlers here.
- Wire `services.requestQueuedCancellation(record)` to a Connector cancellation
  transport for executions not sent yet. The existing gateway's `control` ignores
  unsent ids and its `submit` would invent a cloud-side cancelled result. The
  outbox avoids that path, retries the port while the request remains pending,
  and only host settlement evidence can finish it. Without this external port,
  an unsent cancellation remains requested and visible as unresolved.
- Close the runtime before closing the session store.
- The runtime, Durable link bridge, projection source and conversation adapters
  are exported by `@aimo/durable-host`. Cloud consumes those package exports;
  Pi 1.5.0 imports and shared faux-provider test support stay in this package. Tests of concrete cloud services live in `apps/cloud/test` and use that support.

## P/Q ports

`ExecutionReceiptRuntime.transition(context, event, error?)` takes the gate.
`transitionInGate(context, event, error?)` is for callers already holding it, such
as question answer and delivery transactions. Use `nextStatus` events for blocking
questions and delivery; the runtime observes committed placement and generation
termination for answering/idle/provider-error transitions. `recoverConversation`
converts withdrawn receipts or resolves their queued/placed submission records.

`onReceipt(context, executionId, receipt)` runs inside the gate before receipt
placement. Q can use it to merge ledger-proven created targets and commit the
corresponding prompt/unresolved documents. It must be idempotent by receipt id;
immutable notification revisions remain available in the ledger even after a
newer settlement. Use the returned HostApi/ledger rather than discovery. The
callback is optional because those snapshot documents are Q-owned.

The shared host-api addition is `StatusDocument.error?: string` in `documents.ts`.
No dependencies or legacy Pi versions changed.

The existing ledger retains codemode identity as `callId: parentCallId#ordinal`
in the SHA-256 input, rather than D7's separate `inner` field. Its established
admission contract rejects caller-supplied identity fields; existing tests also
require this encoding. Changing the hash here would lose the ability to recover
already committed journal/ledger identities without a migration. The tool and
reconciler therefore preserve these bytes and still enforce one execution per
persistent inner invocation. A canonical-identity migration is outside this
implementation; it must coordinate existing ledger records and codemode journals.

## Validation

All four touched packages passed their workspace `typecheck` scripts:
`@aimo/durable-host`, `@aimo/ext-aimo-core`, `@aimo/host-api`, and `@aimo/cloud`.
`node scripts/check-extension-boundaries.mjs` and `git diff --check` passed.

Workspace package test scripts passed: durable-host 115 tests, ext-aimo-core 58,
and host-api 15. After the final runtime lifecycle changes, all 10 runtime receipt
and steering tests plus the cloud runtime integration test passed again.

The full flat cloud suite ran with dotnet removed from PATH and live-provider
flags unset: 1,424 passes, two identity-encoding failures, 15 skips and one todo.
The two failures drove the compatibility decision above; both passed after
restoring the existing encoding. The final focused cloud rerun passed all 43
checks across `host-l0-admission`, `host-l0-services`, `host-l0-recovery`,
`host-execution-identity`, `durable-execute-tool`, `durable-execution-wait`, and
`durable-runtime`. This includes the new queued-cancellation regression. The
entire slow cloud suite was not repeated after those focused fixes.

New provider-facing tests use Pi 1.5.0's faux provider. Property tests use fixed
seeds and 20–24 runs. No dependencies, refs, commits or production data changed.
GitNexus impact was attempted against this worktree, but it has no registered
index; graph risk remains unresolved. No other checkout's graph was substituted.

## Integrated cloud startup

`apps/cloud/src/durable/startup.ts` composes these ports; `main.ts` calls it once
by default. `AIMO_DURABLE_ENABLED=0` and `AIMO_DEFAULT_RUNTIME` are invalid startup configuration. Storage and the
owner lock use the configured cloud data directory (`durable.sqlite` and `durable.owner.lock`). Model metadata and
roles come from `AIMO_DURABLE_MODELS_FILE`, or `models.json` in `AIMO_PI_CONFIG_DIR` (default `/var/lib/aimo-model`).
`shippedModelRoles` supplies parent, compaction, classifier and visual-review defaults. `models.json` roles override
those defaults, and extension settings override the file roles. Worker roles are unconfigured until the workers extension
configures them. `deploy/workbench/models.json` is a matching example. The Pi registry resolves each selected provider/model. Startup checks auth, text input,
context bounds and thinking support, plus image input for visual review. Parent and compaction are required; failed
optional roles are disabled and reported by `/api/v1/health`. Conversation documents and compaction task memos retain
the resolved role, provider, id and configuration revision. Credentials use the configured `auth.json` directly through
`FileModelCredentials`, including serialized OAuth refresh under the auth-file lock; no legacy factory is constructed.
Each role resolves to a separate model clone with its configured window; generation references keep those limits distinct
even when roles share a model. Compaction tasks pin the provider, id, thinking level and window. Recovery uses that
pin across configuration revisions. An unavailable pinned model keeps the task live for retry/restoration instead of
completing it as declined or requesting another model.
Tests use only synthetic authentication and faux providers.

Settings use `AIMO_EXTENSIONS_CONFIG` (default `/etc/aimo/extensions.json`) and
`AIMO_EXTENSION_GATES_DIR` (default `/etc/aimo/extension-gates`). Installed packages
must expose a manifest and a host factory, and their actual package versions must
match the settings pins. SIGHUP reloads validated defaults; existing conversation
selections remain fixed. Tests inject disposable settings and faux models.

The integration persists native-task to web-run bindings before execution
admission, recovers question deliveries before scheduling resumes, starts one
projector for each existing Durable conversation, and starts new projectors on
conversation admission. Watches only wake committed-state projection. The same
conversation gate covers admission, dispatch authorization/submission, scope
changes, answers, delivery, stop and receipt placement. Delivery and stop convert
queued host notifications and question answers to passive entries while holding
that gate. Progress feeds both web events and `HostApi.progress`/execution status.
The HTTP ports route submit, answer, refresh, stop and explicit cancellation to
these services. `/reload` refreshes without invoking a provider.

An execution that is cancelled or expires before it is sent never reached the host: `sent` is persisted under the
dispatch gate before any device I/O. The outbox therefore settles it through the gateway as `suppressed`/`cancelled`
(or `timed_out`) with `not_dispatched` evidence and acknowledges the dispatch item. A dispatch refused by authorization
is retried at each lease until its deadline, then settles the same way. Cancelling a sent execution still waits for host
settlement evidence.

Cloud closes projectors, progress, outboxes and the Harness before closing its
session store. Its default conversation environment uses the existing kernel
isolated directory runner, with a per-conversation scratch directory and read-only
snapshot, conversation-page and skill mounts. A deployment may inject another
`ConversationContainerRunner`; shell execution never falls back to an unrestricted
host shell. The formal-specs choice is committed at admission and controls the
mounted skill files as well as their prompt index.

GitNexus impact was attempted for `DeviceGateway.receive` and the affected runtime
and L0 symbols against `/path/to/aimo/dc-t`. This worktree has no registered
index or `.gitnexus/run.cjs`; graph callers/processes and risk remain unresolved.
The canonical-checkout command was not run because this task explicitly forbids
access to other worktrees. Local inspection confirms the gateway path is socket
accept → receive → validated result transaction → settlement callback and existing
execution projection → result.stored. The callback filters through the indexed
Durable ledger; legacy results execute the existing path.
