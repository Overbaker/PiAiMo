# Experience Memory

Host-independent experience learning runtime for Node 22.19+. The core has **no required runtime npm dependencies**; the optional `./pi` entry uses the existing agent-orchestrator peer. Core, contracts, SQLite storage, private JSONL transport and host adapters have separate entry points. The root entry does not load SQLite, Pi, a vector SDK, or the host application.

## Build and verify

From `/path/to/aimo`:

```bash
npm run build --prefix packages/experience-memory
npm test --prefix packages/experience-memory
npm run check:boundaries --prefix packages/experience-memory
node packages/experience-memory/dist/cli.js --help
```

The tests copy the built package into a temporary directory with no Cloud/Pi/Connector installation, run two independent CLI processes across a restart, and exercise source → review → publication → recall → feedback. The inference and semantic-index fixtures in these tests are explicitly fixtures, not evidence of real-model or Milvus acceptance.

The package is registered in the workspace build and lockfile. The Cloud adapter is loaded only when AIMO_LEARNING_CONFIG is configured. The committed-source release guard remains mandatory.

## What is implemented

- Strict bounded input validation; versioned scope, references, events, snapshots, candidates, memory, jobs, feedback and module configuration.
- SQLite WAL state with synchronous transactions/savepoints, immutable revisions, CAS, mutation ledger, durable event receipts, revision-aware coverage, job leases, fencing and cost reservations.
- Isolated reviews, explicit model identity, bounded snapshots, input/output/cost limits, cancellation and late-usage accounting. A logical timeout never pretends the provider's physical request stopped.
- Automatic qualification using host-provided evidence; candidate/published/lifecycle and index status remain separate. Similarity is not used as correctness confidence.
- Explicit lossless same-identity merge, history, candidate rollback, publication/rejection, pin/archive/restore, deterministic maintenance, source tombstones and delayed old-index cleanup.
- L0/L1/L2 reads, exact identity/keyword/semantic recall, current revision/permission/environment checks, observable partial/degraded coverage and distinct retrieval/use/outcome feedback.
- `off`, `shadow`, `active` and swappable named ports; private bidirectional JSONL RPC, standalone CLI and a background pump.

Historical backfill, bounded segmented review, opt-in consolidation, encrypted backups/purge, the optional Pi adapter, the Milvus worker callback adapter and the Cloud/Web bridge are implemented. Real-model, real-Milvus, production shadow deployment and Windows visual evidence are recorded in the OpenSpec live validation and deployment reports.

## Ports and ownership

Import the types from `@aimo/experience-memory/contracts` and supply an `AdapterRegistry`:

| Port | Host responsibility | Included adapter |
| --- | --- | --- |
| `source` | Return immutable, scoped text and trusted execution/visual evidence; unknown refs return missing | `RegisteredSources` for explicit local inputs |
| `policy` | Authenticate the caller, authorize every requested source/action and supply current model/budget policy | `ScopedPolicy` for explicitly registered standalone scopes |
| `artifact` | Persist exact derived text and return its content ref | `FileArtifacts` with hash checks and fsync |
| `review` | Produce candidates and truthful model/usage data; no host writes | `CompletionReview` wraps an inference callback with no executable tools |
| `index` | Index/search/remove exact memory revisions and return stable receipts | `unavailableIndex`; register a real bridge as `milvus` later |
| `capacity` | Bound aggregate provider/tenant physical requests | `LocalCapacity`; a shared broker must replace it for AiMo integration |

`ScopedPolicy` is a local allowlist adapter, not a replacement for Cloud authentication. Configure only authorized scopes in standalone use. Do not expose the private service pipe or registry to models, users without administration rights, or the public network. All host-facing scoped operations still call PolicyPort; the host must restrict global `switch/modules/tick` administration.

Core persistence is a `KVStore` port. SQLite is the supplied durable adapter. Original transcripts remain with the host; the module stores references and derived revisions. Milvus is a rebuildable projection, never the content authority. The `hash()` helper hashes canonical JSON; `hash(text)` therefore hashes the JSON representation of a string. Host bridges must verify their original raw-byte artifact hash first, then construct a module reference using this helper; stripping a hash prefix is not a conversion.

## Switching modes and adapters

Register adapters at startup; configuration stores **names**, not code, paths or credentials:

```json
{
  "revision": 1,
  "mode": "shadow",
  "source": "cloud",
  "policy": "cloud",
  "artifact": "cloud",
  "review": "completion",
  "index": "milvus",
  "capacity": "shared"
}
```

These names are an integration example, not built-in connectors. Each must exist in the supplied registry before startup/switching succeeds.

| Mode | Intake/review | Normal task recall | Existing data |
| --- | --- | --- | --- |
| `off` | New intake/review disabled | Disabled | Preserved; authorized management remains available |
| `shadow` | Candidate extraction runs | Disabled | Candidates and audit visible for assessment |
| `active` | Eligible content may publish under project policy | Enabled | Current authorized published/stale revisions only |

Direct runtime usage:

```ts
const previous = memory.modules();
await memory.switchModules(
  { ...previous, revision: previous.revision + 1, mode: 'active', review: 'other', index: 'milvus' },
  previous.revision,
  30_000,
);
await memory.reindex(scope); // explicit when the index/profile changes
await memory.flushIndex();  // subsequent ticks continue pending receipts
```

Switching stops admission, cancels live reviews and drains physical model requests. The configuration revision changes only after drain succeeds. Unknown adapters or stale expected revisions leave configuration intact. An uncooperative physical request returns `switch_busy` after the drain timeout; its capacity remains occupied and the old configuration stays authoritative. Its late usage can still settle, but its cancelled proposals cannot publish. Retry a failed/interrupted job explicitly through `retry(scope, jobId)` within its existing attempt budget. Previously queued work remains durable.

Changing an inference **implementation** uses `modules.review`; changing the actual **model** updates the selected PolicyPort's policy/model and increments policy revision. Model selection never implicitly falls back to the parent model. Keep prior artifact adapters registered until all old `bodyRef` mappings are migrated; a new index is rebuilt, not repointed at another embedding profile's vectors. Old processes detect the persisted configuration epoch and must reopen with the current configuration.

Changing the authoritative `KVStore` is an offline operation: drain/close the runtime, consistently migrate the entire database (including revisions, tombstones, receipts and usage), then reopen with the new adapter. This release intentionally has no live metadata-store migration command. Merely choosing an empty SQLite filename starts a different memory store and is not a migration.

## Standalone private process

Create a local administration-owned `.mjs` module exporting `createAdapters()` returning the registry. It may use the included local adapters or call host ports. The module is loaded only from the explicit CLI argument; event/model content cannot choose code to import.

```bash
node packages/experience-memory/dist/cli.js serve \
  --database /absolute/data/experience.sqlite \
  --config /absolute/config/modules.json \
  --adapters /absolute/config/experience-adapters.mjs
```

The CLI starts a background pump. Data goes only through JSONL stdout; diagnostics go to stderr. A parent uses `JsonlPeer(child.stdout, child.stdin)` from `./stdio` and registers reverse-port handlers as needed. Frames use `version:1`, unique `id`, `type`, method/params and a deadline, with a 1 MiB limit and bounded pending requests. Replies preserve request identity. Cancellation and disconnect reject waiting calls instead of fabricating success.

Management methods: `modules`, `switch`, `tick`, `ingest`, `jobs`, `recover`, `retry`, `cancel`, `list`, `read`, `search`, `feedback`, `reindex`, `revoke`, `maintain`, `mutate`, `rollback`, `merge`, `history`, `export`. Scoped calls include `scope`; mutation calls include an idempotency `key`, `expected` revision and an authorized actor. `export` returns a reviewable procedure package; it does not install a skill or execute code.

## Operational limits of this stage

- Register only complete evidence batches within the configured budget. Oversized source snapshots fail visibly with `snapshot_content_over_budget`, preserving the processing gap; they are not silently truncated. For bounded historical import use backfill.start/append/status/cancel. Set batchTokens and maxBatches for lossless segmented review; inputTokens remains the total attempt budget.
- Keyword fallback scans a bounded page of 1,000 records and reports partial coverage at the bound. Vector unavailability reports degraded; indexed-but-revoked/stale hits cannot make unauthorized content readable.
- Deterministic maintenance is always available; model consolidation is separately opt-in and budgeted. The first real observation seeds its timer; dry-run changes neither content nor the next real schedule. Adoption time follows unchanged content across lifecycle revisions; mere search exposure does not refresh it.
- Policy is rechecked at intake, before review, before publication and on access. The production source adapter must derive evidence from the real execution/visual ledger, not from the model's claim of success.
- `close()` aborts logical work and drains physical requests. A noncooperative driver can return `physical_requests_pending`; do not close/reuse its database or capacity broker while it is still completing callbacks.

See the OpenSpec `HARNESS-INTEGRATION.md` for the inspected AiMo attachment points and unresolved compatibility requirements.
