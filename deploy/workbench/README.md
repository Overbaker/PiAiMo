# AiMo workbench deployment candidate

These are reviewable templates, not an installed service. No hostname, TLS certificate, model account or device identity is bundled. The current release needs Node 22.22.1 and npm 10.9.4 on each target OS. The cloud embeds Pi 1.5.0 (legacy loop and Durable runtime); the Windows Connector remains a separate owner process.

## Build and package locally

```sh
# Commit the reviewed changes and verify the deployed baseline first.
node scripts/package-workbench.mjs --previous-release /opt/aimo/current
```

The script requires a clean committed tree, exports that commit into an isolated build directory, installs its locked dependencies, and rebuilds the workbench packages and skills. It includes the independent agent-orchestrator package with its upstream notices, and the knowledge worker source/locked dependencies. It creates a directory and `.tar.gz` under `.aimo-build/releases` with `SOURCE.json`, built outputs, locked workspace manifests and per-file SHA-256 hashes. Existing working-tree dist files are not used. It never copies `node_modules`, model weights, accounts, environment files or persistent data into the release. `--previous-release` requires that release's SOURCE.json and rejects a candidate missing its source commit. For the first legacy migration without SOURCE.json, explicitly supply the known deployed changes, for example `--require-ancestor 6e6a86b --require-ancestor 3d8c247`; do not infer compatibility from a clean build or homepage alone. Install target-platform dependencies after unpacking:

```sh
# Cloud host: installs only the cloud/contracts dependency graph.
npm ci --omit=dev --workspace=@aimo/cloud --workspace=@aimo/contracts --workspace=@aimo/agent-orchestrator --workspace=@aimo/host-api --workspace=@aimo/durable-host --workspace=@aimo/ext-aimo-core --workspace=@aimo/ext-aimo-knowledge --workspace=@aimo/ext-aimo-experience --workspace=@aimo/ext-aimo-advisory-sidecar --workspace=@aimo/ext-aimo-workers --workspace=@aimo/ext-aimo-design-workflows
```

For the Windows package use the equivalent command with `--workspace=@aimo/connector --workspace=@aimo/contracts`. The same source package supports both targets, but Windows ACL/pipe behavior needs Windows acceptance. This is a Node runtime distribution candidate; it is not a signed installer or an auto-updater.

## Cloud setup

Choose a dedicated service account and persistent volume outside the release directory. Review `cloud.env.example`, the service template and the TLS proxy template against that host. Account data is administrator-provisioned JSON described in `apps/cloud/README.md`; `node apps/cloud/dist/main.js --hash-credential` reads the account credential from stdin and generates its scrypt hash. Protect account/environment files and do not place raw credentials in shell history or browser assets.

Set the real public HTTPS origin, the immutable `skills/manifest.json` path and explicit Pi provider/model/credential. Initialize a fresh volume once with `node apps/cloud/dist/main.js --initialize` as the same service owner. This command continues running the HTTP service; stop that initial process normally with Ctrl+C and wait for shutdown before starting the service manager, so the port and volume lock are released. Ordinary starts omit that flag. An existing volume with missing or corrupt storage must be repaired instead of replaced by an empty store.

Alternatively, set only `AIMO_PI_CONFIG_DIR` to an explicitly authorized service owner's Pi configuration directory. This reads `settings.json`, `auth.json` and optional `models.json`; caches are kept under the Cloud data volume. The loader supports standard Pi model configuration and the installed `pi-antigravity@0.7.1` provider implementation, without loading its extension entrypoint, global tools, skills or sessions. No package is installed at startup. The service needs read access to that directory and normal Pi OAuth refresh may update the original locked auth store. Adjust the service filesystem access to the approved config location; do not grant access to an entire home directory for configuration. Configuration loads on the first explicit run, so login and history remain available if the provider cannot initialize. Successful model configuration is reused until the service restarts; failed initialization can be retried by a later explicit run. Tool-declaration diagnostics used in live tests are disabled in normal service startup.

The service listens on loopback behind the TLS proxy. Preserve the browser origin and the original cookie/CSRF headers, support WebSocket upgrades, and disable SSE buffering. Artifact transfers require the proxy body limit to exceed the declared file limit (`AIMO_MAX_FILE_BYTES`, default 128 MiB; the template allows 129m). The app supplies CSP; do not add `unsafe-eval` to make a browser dependency run. The sample service requires the named account, data directory and `/usr/bin/node` to be provisioned; installing the template alone does not create them.

For the deployed 1Panel/OpenResty site, opaque binary uploads need the scoped `aimo-upload-waf.lua` adapter: the default WAF body scanner can misclassify JPEG/CAD/file bytes as XSS and return an HTML 403. The adapter runs the original WAF and only omits body text scanning for the exact `aimo.example.com` UUID upload route, PUT, octet-stream, bounded length and Bearer ticket shape. Actual ticket authorization, identity, expiry, size and hash checks stay in Cloud. Keep it outside the public document root and configure it as this site's `access_by_lua_file`; do not disable the global WAF or whitelist all API paths. Back up the site configuration, run `nginx -t`, and reload gracefully. Validate both allowed file transfer and rejected invalid tickets from a non-whitelisted source; an operator IP whitelist can hide this failure. See the change's `WEB-UPLOAD-WAF-FIX.md` for deployment evidence and rollback paths.

The WAF adapter must invoke the original WAF as a Lua closure using `loadfile` followed by a normal call. `dofile` introduces a C-call boundary and breaks when reading an HTTP/2 or delayed request body needs to yield. Run `luajit tests/deploy/waf-coroutine.test.lua deploy/workbench/aimo-upload-waf.lua tests/deploy/fixtures/yielding-waf.lua` with the deployed LuaJIT, then validate the entire upload from a non-whitelisted browser over HTTP/2: upload application, content, completion, preview/download ticket, download and refresh. Include delayed JSON bodies; validating only the binary PUT does not cover this failure.

The current application authentication limiter uses the direct socket peer: behind this proxy, all users share its 12 login/pairing attempts per minute. This is an explicit limit of the first private deployment; it does not trust arbitrary forwarded-IP headers. A production proxy trust/rate-limit design and its multi-user acceptance remain pending.

## Persistent volumes, capacity and retention

Two volumes hold all durable state; releases never contain them and upgrades never replace them.

| Volume | Owner | Contents | Backup unit |
|---|---|---|---|
| Cloud `AIMO_DATA_DIR` (mode 0700, service account) | `aimo-cloud` service | `aimo.sqlite` (runs, executions, uploads, events, request identities), `initialized` + `volume.id` (volume identity pair), `owner.lock` (single process), Pi transcripts, `artifacts/`, `uploads/` (staged parts) | Stop the service or take a transaction-consistent SQLite backup together with transcripts, artifacts, `initialized` and `volume.id` |
| Connector directory (Windows Router owner, owner-only ACL) | Connector / Launcher | `pairing.json` (device credential), `journal.sqlite` (execution identities, RunIds, raw Router responses, upload receipts), `workspace/<RunId>/` (input/output files), `document-paths.json` | `pairing.json` and `journal.sqlite` together; `workspace/` is reproducible except for results not yet uploaded |

Declared bounds (code: `cloudStorageDeclaration` in `apps/cloud/src/storage-limits.ts`, `connectorStorageDeclaration` in `apps/connector/src/storage-policy.ts`; both are checked against the running defaults by `storage-declaration.test.ts` / `storage-retention.test.ts`):

| Bound | Default | Setting | At the bound |
|---|---|---|---|
| Cloud database | 512 MiB | `AIMO_MAX_DATABASE_BYTES` | `storage_capacity` (507); new admission refused, SQLITE_FULL rolls the whole transaction back |
| Cloud volume (transcripts, artifacts, orphan files) | 4 GiB | `AIMO_MAX_VOLUME_BYTES` | `storage_capacity` (507) |
| Cloud artifact bytes | 2 GiB | `AIMO_MAX_ARTIFACT_BYTES` | `artifact_capacity` (507); nothing is deleted to make room |
| Single file | 128 MiB | `AIMO_MAX_FILE_BYTES` | `artifact_too_large` (413) before and during transfer |
| Replayable events per conversation | 20,000 | `AIMO_RETAINED_EVENTS` | Older events are trimmed; an older cursor gets `resync_required` and a fresh snapshot |
| Connector journal | 100,000 executions | — | `journal_capacity`; new admission refused, no identity deleted |
| Connector diagnostics | 10,000 records | — | Oldest removed first, never one of an unsettled execution |
| Connector transfer | 128 MiB per file | — | `artifact_too_large` |
| Connector workspace | 7 days | — | At Connector start, `workspace/<RunId>` of settled executions (result complete and acknowledged, or transfer closed) older than 7 days is removed; unsettled, unknown and unmapped directories and links are kept |

Retention never touches deduplication evidence: client request IDs, run and execution records, upload completions and Connector journal rows survive restarts and content cleanup, so an old key can only return its original record, never start a new task. A missing volume, a replaced database, a missing or corrupt journal, or a volume/journal identity mismatch refuses to start or admit work; do not "repair" it by initializing an empty store.

## Authentication configuration

| Item | Where | Notes |
|---|---|---|
| Accounts | `AIMO_ACCOUNTS_FILE` (JSON, readable only by the service account) | Administrator-provisioned; credentials are scrypt hashes from `--hash-credential` |
| Browser session | HttpOnly/Secure/SameSite cookie plus CSRF header | The TLS proxy must preserve `Cookie`, `X-CSRF-Token` and the browser `Origin`; `AIMO_PUBLIC_URL` must be the real HTTPS origin |
| Google sign-in (optional) | `AIMO_GOOGLE_CLIENT_FILE` | See `GOOGLE-LOGIN.md` for the client file and the account mapping |
| Model credentials | `AIMO_PI_PROVIDER` / `AIMO_PI_MODEL` / `AIMO_PI_API_KEY`, or `AIMO_PI_CONFIG_DIR` | Kept in the service environment/config only; never in the release, browser or Pi prompt |
| Device credential | Connector `pairing.json` only | Issued once by `/connector/v1/pair` or browser device login; never returned to the web page; revocation stops new dispatch while existing results stay queryable |

## Windows pairing

Windows installation and publication retain the **AiMoOutput** name. Put Connector releases under `AiMoOutput/lib/connector/releases/<release-id>` and the stable `Login-AiMo.cmd` / `Start-AiMo.cmd` entries at the `AiMoOutput` root. Do not create a separate AiMoConnector installation directory. See [Windows product layout](OUTPUT-LAYOUT.md), including the process-local Windows command PATH and safe migration requirements.

First-time browser pairing starts from `AiMoOutput/Login-AiMo.cmd`; subsequent connections use `AiMoOutput/Start-AiMo.cmd`. Both run as the existing Router owner. The following manual code flow is a compatibility alternative:

Use the existing Router owner's interactive Windows account and the reviewed Router/P0 build. Pair with the one-time code created in the web UI:

```powershell
node apps/connector/dist/main.js pair --cloud-url https://YOUR_ORIGIN --pairing-id PAIRING_ID --pairing-code ONE_TIME_CODE
node apps/connector/dist/main.js run
```

Keep the resulting identity, SQLite journal and protected workspace together. The Connector opens outbound WSS and existing named pipes. It does not install a service, launch Rhino or change Router ACLs. Do not run two Connector processes with the same identity.

## Project workspace (sandbox)

Each project gets a folder `<AIMO_DATA_DIR>/projects/<projectId>/` initialised with `openspec init --tools pi`; Pi's read/write/edit/bash for the parent session and its workers run only inside that project's Docker container (`aimo-sbx-<key>`, image `aimo-sandbox:<deploy/sandbox/VERSION>`, only the project folder mounted at `/project`, UID 10001, no capabilities, read-only root, no host environment). Build the image with `deploy/sandbox/build.sh`. Install `deploy/sandbox/firewall.sh` as `/usr/local/sbin/aimo-sandbox-firewall` with `aimo-sandbox-firewall.service` enabled: it creates the `aimo-sbx` bridge network and drops sandbox traffic to loopback, private, link-local, CGNAT/tailnet, multicast and host addresses while public egress stays open. The Cloud never creates that network itself, so sandboxes stay unavailable until the firewall unit has run; order the Cloud unit after it (`Requires=aimo-sandbox-firewall.service` and `After=aimo-sandbox-firewall.service` in a drop-in). The service user must be able to run `docker`, which is equivalent to root on the host; grant it deliberately.

`AIMO_PROJECT_WORKSPACE=0` restores the previous behaviour (no built-in tools, no project skills, read-only project file endpoints answer 503); unset follows `AIMO_SANDBOX_ENABLED` (default on). Optional overrides: `AIMO_SANDBOX_IMAGE`, `AIMO_SANDBOX_NETWORK`, `AIMO_SANDBOX_BRIDGE`, `AIMO_SANDBOX_DOCKER`, `AIMO_SANDBOX_CPUS` (2), `AIMO_SANDBOX_MEMORY` (4g), `AIMO_SANDBOX_PIDS_LIMIT` (512), `AIMO_SANDBOX_TMPFS_SIZE` (256m), `AIMO_SANDBOX_EXEC_TIMEOUT_MS` (600000), `AIMO_SANDBOX_IDLE_STOP_MS` (1800000), `AIMO_SANDBOX_MAX_PROJECT_BYTES` (10 GiB), `AIMO_SANDBOX_USAGE_CHECK_INTERVAL_MS`, `AIMO_SANDBOX_MAX_RETAINED_OUTPUT_BYTES`, `AIMO_SANDBOX_START_TIMEOUT_MS`. Usage is measured after commands, so a project over its data cap refuses further commands until files are removed from the host side; a single command can still write past the cap before it is measured, so keep enough free space on the data volume.

## Candidate compile check (optional sidecar)

Worker code candidates can be compile-checked in the cloud before the parent ever sees them, against the
same reference set the host compiles with. The check answers `compiled`, `errors` (with line/column
diagnostics) or `not_run` with a reason — it never answers anything stronger, so a missing or broken
sidecar simply leaves candidates in the state they had before the check existed.

Requirements on the cloud host:

- **.NET 8 runtime** (`dotnet --version` ≥ 8.0). The sidecar ships as `AiMo.Compile.Service.dll` plus a
  reference directory inside the release; nothing is restored or compiled at run time.
- **Reference directory** holding `RhinoCommon.dll`, `Rhino.UI.dll`, `Eto.dll` and the script base chain
  (`AiMo.Common.dll`, `AiMo.Core.dll`, `AiMo.Rhino.rhp`). The base chain really is a `.rhp`: that is the
  Rhino plugin AiMo.Rhino is emitted as, and Roslyn reads metadata by content, so the extension is
  cosmetic. Renaming it would only make the release harder to audit. Any missing required reference makes
  every check report `not_run: reference_missing:<name>` rather than a more lenient verdict.
- **Memory budget.** The sidecar is a stdio child of the cloud process and therefore shares its cgroup;
  systemd cannot give it a separate quota without moving the transport to a socket. Measured on India
  (2026-09-21): 198 MB resident once the 189 references are loaded, ~300 MB peak while compiling, and only
  5–20 MB more for 16 concurrent compiles. Size `MemoryMax` for the pair, as the service template does.
- Per-check cost is milliseconds: 8 ms median for a typical candidate, 125 ms for the largest seen in
  production (19 KB), 4 ms when the candidate does not compile. The first call after start pays ~1.3 s
  to load reference metadata.

The sidecar writes nothing, loads nothing it compiles, and opens no network connections; it only reads the
release's own reference directory and emits to an in-memory stream.

## Fast-tier gate timeouts and the experience capture backfill

The `experience_capture` and `generation_options` gates call the worker policy's fast-tier model with minimal
reasoning. Their bounds follow measured latency (2026-09-29, production luna: capture 5.9–7.8 s, card image
3.5–3.9 s; re-measure with `scripts/gate-latency-probe.mjs`, which prints latencies only):

- `AIMO_EXPERIENCE_CAPTURE_TIMEOUT_MS` (default 45000): capture runs after the run is terminal, nothing waits for it.
- `AIMO_GENERATION_GATE_TIMEOUT_MS` (default 8000): the canvas generation popover shows 「判断中…」 meanwhile.

Captures that fell back for a transient reason (timeout, gate failure, shutdown) get one retry per run. On every
start, 30 s after boot, the Cloud retries such receipts younger than `AIMO_EXPERIENCE_BACKFILL_DAYS` (default 7;
`0` disables) one at a time, at most `AIMO_EXPERIENCE_BACKFILL_LIMIT` (default 50) per start. Captured runs and runs
whose retry is spent are never touched, so the backfill is idempotent; its last report is the store record
`experience_health/backfill`. No operator script is needed.

## Hybrid modeling and paid Tripo generation (optional, default off)

`AIMO_HYBRID_MODELING=1` enables the hybrid-modeling bridge (fit, decompose, evaluate on managed geometry). Paid 3D
generation is a second, explicit opt-in: `AIMO_HYBRID_GENERATION=tripo` **and** a `TRIPO_API_KEY` in the service
environment. Without both, `shape.generate` is not registered and workers are not offered it.

Keep the Tripo credentials in their own root-owned file, not in `cloud.env` and never in the release or repository:

```
/etc/aimo/tripo.env   (mode 0640, owner root, group aimo-cloud)
TRIPO_CLIENT_ID=...
TRIPO_API_KEY=...
```

Load it with an additional line in the Cloud unit (or a drop-in), after `EnvironmentFile=/etc/aimo/cloud.env`:

```
EnvironmentFile=-/etc/aimo/tripo.env
```

The leading `-` keeps the service starting when the file is absent (generation then stays unavailable). The key is
read from the environment at call time; it is never written to jobs, artifacts, logs or error messages, and model
downloads are fetched without it. Rotate by replacing the file and restarting the service. The adapter pins Tripo API
v3 and model `v3.1-20260211` with texture off (10 credits per text task, 20 per image task at the 2026-09-28 price
list); see `packages/hybrid-modeling/src/adapters/tripo.ts` (`TRIPO_RECORD`) for the verified API, pricing and terms
record. v3 has no cancel endpoint: cancelling a job is local and the provider task may still run and be billed.
Egress to `openapi.tripo3d.ai` and `*.tripo3d.com` (model downloads) must be allowed.

## Update and recovery boundary

Keep old releases separate from the persistent cloud and Connector volumes. Before replacing a running release, stop admission operationally and reconcile active work; the current service has no online read-only maintenance switch. Its graceful shutdown fences/aborts owned model loops, but a process stop does not prove a Windows execution stopped. Cloud downtime also interrupts queries, cancellation and downloads, so zero-downtime/read-only rollback acceptance remains open.

Back up SQLite consistently together with Pi transcripts, managed artifact files and the Connector journal. Project folders under `<AIMO_DATA_DIR>/projects/` (each project's files and OpenSpec design ledger, the only copy the service keeps) are part of the same data volume backup. Do not copy a live SQLite database without its transaction-consistent backup procedure. Never delete deduplication identities to recover disk space. On restart, query uncertain execution IDs and use explicit resume; opening the browser must not restart a model. A previous release can reopen the same volume only after storage/schema compatibility is verified; automatic down-migration is not supplied.

Cloud backups now also include `initialized` and `volume.id`, which is paired with an identity in SQLite. Coherent older v1 data is upgraded in place without removing request records; a missing or mismatched pair requires repair, never automatic empty initialization. The optional `AIMO_MAX_*` settings in the environment template bound new-work admission. The whole-volume default is 4 GiB including transcripts and orphan files; this is not a substitute for target-host disk provisioning. Existing queries/cancellation/result tracking are not deleted or disabled merely to regain quota.

Live provider conversation, trusted WSS/TLS, Windows ownership and bounded Rhino/GH effects remain explicit acceptance items in OpenSpec. Local transport tests and this archive do not mark them passed.

## Pi Durable 1.4 storage and process recovery

The cloud embeds official, unpatched Pi/Durable 1.5.0. The independently versioned
`pi-server` and `pi-protocol` packages remain at their published 1.1.0 versions.
Opening a pre-1.4 Durable SQLite database upgrades it to schema 2; SDK 1.3 and older
cannot reopen that database. Rehearse on a consistent private backup using storage
only, and compare every data table before enabling the new runtime.

An official `session_failed` report closes HTTP/Connector admission and triggers
bounded process shutdown with a nonzero exit code. Ordinary task/listener reports
do not restart the service. Cleanup has a 45-second bound; the service template
uses `Restart=on-failure`, `RestartSec=5`, and at most three starts in 300 seconds.
Install the matching limits in the actual service unit or a drop-in. Once the limit
is reached, repair the underlying fault before resetting the failed service.

Take a coherent stopped backup of the full persistent volume before the first
1.4 start. A rollback requires stopping the new process, preserving its new state
for reconciliation, restoring the pre-upgrade volume and matching extension gate
records, and only then starting the old release. Never point the old runtime at
schema 2 or silently discard post-upgrade work. Restart preserves existing task
identities and journals; it does not establish that an uncertain external host
effect stopped, and the host adds no retry of a rejected commit callback.
