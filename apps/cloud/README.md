# @aimo/cloud

Single Node service combining AiMo product sessions and embedded Pi SDK 1.4.0. HTTP follows the generated 33-route OpenAPI registry. `GET /api/v1/executions/{id}` exposes the authorized sanitized report and evidence separately from task summaries, including a truthful pending result. Connector connects outbound to `/connector/v1/channel`; cloud never imports the Windows pipe client.

## Run

From the repository root:

```sh
npm ci
npm run build:skills
npm run build -w @aimo/contracts
npm run build -w @aimo/cloud
npm run build -w @aimo/web
node apps/cloud/dist/main.js --hash-credential
```

The last command reads a credential from standard input and prints its salted scrypt hash. Store an administrator-provisioned JSON account list in a protected file, for example:

```json
[{"principalId":"designer","accountName":"designer","displayName":"Designer","credentialHash":"<salt>:<scrypt hash>","projectIds":[]}]
```

Set configuration names below, then initialize a **new** persistent volume explicitly:

```sh
node apps/cloud/dist/main.js --initialize
```

Later starts omit `--initialize`. An initialized volume whose database disappeared is never recreated by this flag. A second process cannot share the volume. A stale owner lock is removed only after the recorded process is confirmed absent. Corrupt databases or ambiguous locks require operator repair; they never become an empty accepting service.

| Variable | Meaning |
| --- | --- |
| `AIMO_ACCOUNTS_FILE` | Required protected preconfigured account JSON; credentials never enter Pi context; valid file replacements hot reload automatically |
| `AIMO_DATA_DIR` | Persistent volume; default `.aimo-cloud` |
| `AIMO_PUBLIC_URL` | Browser-visible origin; default `http://127.0.0.1:3000`; non-loopback requires HTTPS |
| `AIMO_PORT` | Listener port, default `3000` |
| `AIMO_BIND_HOST` | Listener address, default `127.0.0.1` behind a TLS reverse proxy |
| `AIMO_WEB_ROOT` | Optional built web directory, e.g. `apps/web/dist` |
| `AIMO_SKILL_MANIFEST` | Published immutable skill manifest; main defaults `.aimo-build/skills/manifest.json` |
| `AIMO_PI_PROVIDER` | Explicit installed Pi provider identifier |
| `AIMO_PI_MODEL` | Explicit model identifier from the installed Pi model catalog |
| `AIMO_PI_API_KEY` | Server-side provider credential; no fake engine fallback |
| `AIMO_PI_CONFIG_DIR` | Alternative explicit directory containing Pi settings/auth/models; cannot be combined with the three Pi variables above |
| `AIMO_GOOGLE_CLIENT_FILE` | Optional protected Google Web OAuth client JSON; accounts opt in through their google email/subject mapping |
| `AIMO_MAX_DATABASE_BYTES` | New-work admission limit for SQLite plus WAL; default 536870912 |
| `AIMO_MAX_VOLUME_BYTES` | New-work admission limit for the whole data directory, including transcripts/orphans; default 4294967296 |
| `AIMO_MAX_ARTIFACT_BYTES` | Aggregate artifact/staging/reservation limit; default 2147483648 |
| `AIMO_MAX_FILE_BYTES` | Per-artifact limit; default 67108864 |
| `AIMO_RETAINED_EVENTS` | Retained replay events per conversation; default 20000 |

Production requires a configured Pi provider/model/credential before any model prompt. No API call occurs merely from reading product history. Pi's public SDK package currently imports `pi-server` without declaring it; this workspace pins the matching `@earendil-works/pi-server` explicitly so the published SDK entry can load.

The Cloud watches the account file's parent directory so an administrator can publish a complete replacement with an atomic rename. A replacement is fully parsed and validated before it replaces the in-memory allowlist. Invalid JSON, an empty list, duplicate identities or invalid credentials are rejected while the last valid configuration remains active. Removing an account revokes its existing browser sessions on their next authenticated request. File ownership and mode remain an operator responsibility; account contents are never exposed through an administration API.

HTTPS termination and public-origin routing belong to the deployment proxy. It must forward WebSocket upgrades and disable buffering for SSE; cookies are Secure on HTTPS, HttpOnly, SameSite=Strict, with required CSRF headers on browser mutations. Plain HTTP is accepted only for a loopback public origin. For the web development proxy, set `AIMO_PUBLIC_URL=http://127.0.0.1:4173`; artifact transfer tickets are relative URLs resolved against the appropriate browser/cloud origin.

## Ownership and persistence

- Pi JSONL owns user/assistant chat history. Pi custom entries associate run IDs and streaming message IDs with that same transcript. SQLite contains only product metadata, execution facts, event projections and message identity deduplication. It is not another editable chat engine.
- New runs persist the request hash, frozen board/artifact/target input and pinned skill release before HTTP 202. Repeated requests resolve before checking later board revisions or conversation busy state. One nonterminal run owns each conversation.
- Each Pi tool call receives a durable execution ID. Cloud writes send intent before the socket write; Connector receipt never becomes host acceptance. A reconnect queries the original execution and never resubmits a write.
- Cancellation fences new tools before Pi abort and independent Connector cancellation. Model stop plus cancellation ACK does not establish host stop. Late genuine results remain attached to their original execution, including after close-tracking.
- Restart marks live runs interrupted or recovery_required and never starts a model. Explicit resume requires reconciled, complete results; an open input request must be answered instead. Close-tracking is limited to a stopped model and matching revision and preserves execution records.
- SSE event sequences are per conversation. A snapshot carries the matching cursor; expired cursors return the canonical resync response. Closing a browser subscription does not terminate the Pi loop.
- Upload content is bounded, hashed and fsynced before immutable metadata becomes available. Tickets carry no local path. Device artifact access is restricted to its assigned execution inputs/outputs. Files are persisted before metadata; a crash after rename can finish the same upload without rerunning host work.

Default limits are 512 MiB SQLite (including WAL), 64 MiB per file, 2 GiB aggregate artifacts/reservations and 20,000 retained events per conversation. Constructor options expose these limits to deployment wiring. Capacity rejects new work while retaining request/execution deduplication evidence; this release never automatically deletes task/execution tombstones or artifact versions. Event trimming is independent. Upload and download tickets expire, but transfer and deduplication metadata remains until an explicit retention policy is introduced.

The whole data directory also has a 4 GiB admission budget and a 200,000-entry scan limit. Its measured logical file bytes include Pi transcripts, SQLite/WAL, uploaded partial files, orphaned result files and configuration data. New uploads account for their still-unwritten reservations. Reaching an admission limit refuses new work/tools; queries, cancellation and late execution records remain available. This is an application admission budget, not an OS disk quota or a guarantee that an already-running model/report write can never exceed it. A physically full disk can still fail a write; SQLite FULL rollback preserves the original failure and does not publish the transaction's pending events.

Initialized storage requires the expected database schema and data directories. A private `volume.id` file is paired with a SQLite identity record; replacing the database, losing one side of that pair, or substituting a live volume disables new admission. Coherent legacy v1 stores with neither identity half gain a pair without deleting existing records. An interrupted identity upgrade with only one half present fails closed for operator repair. Backups must keep the database, volume identity, initialization marker, transcripts and artifacts consistent. No automatic process deletes orphan files or deduplication identities to regain admission capacity.

## AiMo skills and tools

The release manifest declares source, trust reference, version, runtime needs and a content hash. Only the published skill files are loaded; globals, workspace AGENTS files, Pi extensions, prompt templates and built-in shell/file tools are disabled. Each accepted run keeps its pinned content. Existing skill instructions for Windows commands are overridden by the cloud binding preface: use `aimo_discover`, `aimo_execute` and managed artifact bindings.

Registered tools provide discovery, allowlisted skill reading, managed artifact reading, operation/code execution, immutable code creation, versioned clarification and verified completion. Operations are checked against exact observed versions and parameter schemas. Cloud injects project/run/conversation/agent/execution identity, target and deadline. It never accepts a model-supplied alternate target or absolute output path. Explicit C#/Python intent remains in the frozen Pi context and must use current advertised AiMo capabilities; `GhCode` alone does not prove a Python runtime exists.

Images and UTF-8 text/code/JSON can be returned directly to Pi from authorized managed artifacts. The model transfer limit is 8 MiB; text is additionally limited to 256 KiB. PDF, CAD and other binary formats currently return explicit unsupported-extractor metadata. The web still renders PDF pages; cloud PDF content extraction and direct CAD parsing are not implemented.

Completion is an explicit tool verification against reconciled results and available artifact refs, followed by successful Pi loop termination. It does not assert geometric quality without model/user inspection. Metrics record model turns, first successful execution latency and rejected domain tool calls in the run metadata. No before/after production evaluation is claimed.

## Verification and integration

```sh
npm run build -w @aimo/cloud
npm test -w @aimo/cloud
```

Tests use an explicitly injected Pi factory for lifecycle/crash permutations, real HTTP/SSE/WebSocket transport, SQLite and filesystem artifacts. Separate tests construct the actual Pi 1.3 SDK and project its actual JSONL SessionManager entries without model network calls. Root integration can construct `AiMoSessionService(options)` and `CloudHttp(service, options)`, call `listen(0)`, obtain `server.address()`, then `close()`.

These checks cover local cloud component behavior. Live provider conversation, real Windows Connector/Router, P0 write fences, device restart and TLS deployment acceptance require external credentials/machines and remain unverified here. No deployment, provider call or Windows action was performed.
# Workflow diagnostics

The embedded Pi session exposes `aimo_reconcile` for original executions belonging
to the active run. Known terminal results with failed output delivery get one
bounded recovery query before returning to the model. Reconciliation uses the
Connector's original journal and never submits a replacement host operation.
Completion errors identify unresolved executions; changing the summary or
artifact list cannot bypass result completeness.

Skill publication uses `skills/*/CLOUD.md` and explicitly included domain sections
from the local skills. The publication records both source hashes. Local skill
and artifact tools do not query Windows capabilities; discovery/target binding,
host execution, SDK execution rejection and the actual dispatch check retain
capability validation. Identical simultaneous discoveries share one request only
within the same connection epoch and target scope.

For an administrator's read-only report:

```sh
node scripts/report-workflow.mjs /path/to/aimo.sqlite [runId]
```

The report includes aggregate model/tool timings, SDK and Cloud rejection counts,
discovery calls, execution waits, user-input waits and reconciliation waits.
Model time ends at the assistant message, before its tools execute; execution
wait includes remote execution and initial delivery, not isolated Rhino CPU time.
Input token counts include cache reads; reasoning is a subset of output usage
when supplied by the provider and must not be added again to output tokens.
Diagnostics are best-effort observations and cannot abort the agent on failure.
Legacy rows are labelled `legacy-callback-only`; their zero invalid-call counter
does not prove the SDK accepted every call. Reports exclude conversation content,
tool arguments and credential stores.
