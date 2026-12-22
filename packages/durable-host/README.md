# Durable host foundation

This package owns the Pi Durable 1.4.0 Harness lifecycle. The Cloud service also
uses the Pi 1.4.0 SDK for its legacy session loop.

`openDurableStorage(path)` uses Pi's portable SQLite core over its asynchronous
`NodeSqliteDatabase` facade backed by `node:sqlite`. It verifies WAL and FULL on
the same connection before opening the core. `storage.readPragmas()` reads that
connection for diagnostics. In-memory databases are refused because they cannot
enable WAL.

`startDurableHost({ storagePath, lockPath, models, settings, extensions })` first
acquires ownership, then opens storage, installs extensions in supplied order,
opens the Harness, inspects every live task for a missing definition, and resumes.
`MissingTaskDefinitions` includes all missing kinds, versions and task IDs.
Failure closes the Harness/storage without scheduling pending work.

The owner lock is a **separate SQLite database**, kept in DELETE journal mode and
EXCLUSIVE locking mode. An exclusive transaction writes an owner row and commits;
SQLite retains the OS lock on the connection after that commit. The connection
is retained for the process lifetime, including after host close or bootstrap
failure. The PID row is diagnostic only and is never used to judge ownership.
Waiters retry without blocking the Node event loop and log every ten seconds.
Process exit, including SIGKILL, releases ownership through the kernel. Do not
delete or replace a live lock file. Use the same lock path for every process
sharing a storage file, and distinct paths for the lock and Durable database.

`buildModels(config, options?)` takes the `providers` map from AiMo's models.json
as a value, merges supplied metadata with the installed Codex model catalog,
and returns `{ models, parent, compaction }`. It fixes Astra's window at 800000;
`parent` and `compaction` are Pi agent changes with `high` and `medium` thinking.
Apply `parent` when creating the parent conversation. `options.credentials` accepts
a caller-owned Pi credential store; `options.provider` supports a supplied provider
(including Pi's faux provider for tests). Construction does not read credential
files, refresh providers, or make requests. `durableSettings()` returns D9/D10's
compaction, tool execution, progress and input queue policies.

`PairDoc` is the session-scoped `aimo.pair` document. `readPair(readerOrTx)` reads
it from the Harness or a commit; the commit form materializes an uninitialized
document if absent. `advancePair(tx, { pairId, linkSeq })` initializes or advances
the Durable side in the caller's link commit. Repeating an equal checkpoint is
idempotent; changing the pair ID or reducing the sequence is refused. Initializing
the ID is the caller's responsibility: no ID is generated on reopen.
`comparePair(ledger, durable)` returns `ok` only for equal initialized checkpoints;
missing, invalid or mismatched checkpoints return `reconcile`. The admission gate
and ledger reconciliation are implemented later by the L0 bridge (task 3.2).

Run `npm run typecheck -w @aimo/durable-host` and `npm run test -w @aimo/durable-host`.
Tests include Pi's storage conformance suite, real child-process ownership tests,
package pins, missing-definition refusal, atomic pair checkpoints, and faux-provider
request metadata. Fixtures create temporary files only inside this package.

The image transport spike is covered offline by
`test/durable-image-spike.test.ts`. It runs a Durable image tool through Pi's faux
provider, intercepts the real Codex request builder before transport, and checks
the committed result, watch reconnect and SQLite reopen. No credentials or
provider network requests are needed.

For the pending real check, prepare a dedicated JSON file containing
`{"accessToken":"<current Codex OAuth access token>"}`. The script reads only
`AIMO_SPIKE_AUTH`, refuses protected credential directories (including symlink
targets), and does not log in, refresh tokens or fall back to another credential
source. Use a fresh output filename; evidence is created exclusively with mode
0600. From the repository root, when a real provider call is authorized:

```bash
AIMO_SPIKE_AUTH=/absolute/path/to/spike-auth.json \
AIMO_SPIKE_OUT=/absolute/path/to/image-spike-evidence.json \
node --import tsx packages/durable-host/scripts/image-spike.ts
```

The script uses a faux response to select `spike_image`; the Durable tool returns
the generated 32×32 red PNG. The next provider step makes exactly one real
`openai-codex/gpt-6-astra` request with reasoning `high`, SSE transport, no retries
and a 180-second deadline. It prints the answer and records the built request,
parsed provider events, normalized response, submission result and reconnected
tool entries. Fixture cost rates are zero and are not billing estimates. Review
that the answer describes a red square, that the request contains the exact PNG
data URL, and that the reconnected entry retains it; record the outcome in
`openspec/changes/aimo-preloaded-context-minimal-sync/IMAGE-SPIKE.md` before marking
task 2.2 complete. This real check has not been run as part of the offline spike.
