# @aimo/connector

Windows owner process for the `aimo/v1` outbound device connection. It wraps the existing wire v3 Router client, keeps a durable execution journal, and transfers managed artifacts. It does not change Rhino/Grasshopper projects or the existing Router ACL.

## Build and run

Use the repository lockfile and Node 22.22.1 (minimum 22.19.0). From the repository root:

```sh
npm run build -w @aimo/contracts
npm run build -w @aimo/connector
npm run test -w @aimo/connector
```

Normal Windows users run `AiMoOutput\\AiMo.Launcher.exe`. A clean first run validates the bundled
Connector manifest/runtime, opens the browser automatically, and reconnects after approval. It resolves
Windows identity and ACL tools from the detected Windows system directory rather than the inherited
`PATH`; Git or other POSIX tool directories cannot replace those executables.

If the loopback browser callback is unavailable, the Launcher exposes pairing ID and masked one-time-code
fields. It sends them only over the inherited private stdin protocol, never on the process command line or
in status/reply frames, and automatically connects after the same protected credential/journal creation.

The following CLI is a maintenance compatibility surface only, under the same owner account as Router:

```powershell
node apps/connector/dist/main.js login --cloud-url https://aimo.example
# Legacy pairing remains available when a browser cannot run on the execution machine:
node apps/connector/dist/main.js pair --cloud-url https://aimo.example --pairing-id PAIRING_ID --pairing-code ONE_TIME_CODE
node apps/connector/dist/main.js run
```

The web application creates the one-time pairing code. Device credentials are returned only to the CLI. HTTPS and WSS with normally trusted certificates are required; there is no certificate-validation bypass. The executable does not accept another pipe owner, start a Windows service, restart Rhino, or replace a running Router.

The normal `login` command opens the system browser and automatically receives a PKCE-bound authorization code on a temporary 127.0.0.1 callback. The browser signs in and explicitly approves the displayed device. Only the Connector redeems the code for protected device credentials. No credentials are written on denial or timeout. Compatibility cmd files in a full release only forward to `AiMo.Launcher.exe`; they are not separate setup programs. See `deploy/GOOGLE-LOGIN.md` in the release for server-side Google setup. Browser and protocol tests do not substitute for Windows operator/Router acceptance.

Optional settings are `--data-dir` / `AIMO_CONNECTOR_DATA_DIR`, and `--cloud-url` / `AIMO_CONNECTOR_CLOUD_URL` during pairing. Default data directory is `<current user home>/.aimo/connector`. Ordinary `run` always uses the cloud origin recorded during pairing. A per-user lock under `<current user home>/.aimo` excludes a second Connector even when it selects another data directory. Windows storage ACLs remove inherited and other explicit access entries and grant only the current SID full control; the POSIX test adapter uses owner-only permissions. PowerShell and `whoami.exe` are required for Windows owner ACL setup.

`pairing.json`, SQLite database/WAL/SHM, and the workspace belong together in protected durable storage. Starting an already initialized Connector with a missing, corrupt, or differently paired journal fails closed. A new empty journal is created only by initial pairing. Execution identity records and cancel tombstones are not automatically deleted. Defaults are 100,000 retained identities, four concurrent operations, 64 MiB per artifact, 4 MiB expanded Router payload, 16 MiB Router frame, and a maximum 600 second execution deadline. Capacity exhaustion requires planned storage maintenance; deleting execution identities is not a safe cleanup operation.

`dist/` is a separate Node deployment artifact, not part of Rhino net48/net8 plugin output. Run the locked dependency installation on the deployment machine/workspace and copy the built contracts/connector package outputs together. A standalone Windows installer, auto-update, credential rotation UI, and scheduled startup registration are not provided here.

## Language and diagnostics

The loopback login callback page answers in Chinese when the callback request's `Accept-Language` prefers `zh`, otherwise in English. When `AIMO_CONNECTOR_LOG_DIR` is set (the Launcher sets it to `%LOCALAPPDATA%\AiMo\Logs`), diagnostic output also goes to a redacted rolling `connector.log` (5 × 2 MiB); stderr is unchanged and nothing is written without the variable. The launcher action `collect_diagnostics` writes `connector-diagnostics.json` there: the current view plus the newest journal diagnostics (at most 500, within 4 MiB, one redacted record per line). Redaction rules match the Launcher's and are pinned by `TestSupport/diagnostics-redaction-cases.json`. No network request is made for either.

## Durable execution behavior

An `execution.received` reply proves journal receipt only. Before calling Router the journal fixes the cloud execution/agent/conversation/project IDs, local UUID, immutable digest, deadline, full local frame (including request UUID), and dispatch intent. Same identity/same digest restores that record. A different digest conflicts. Cancel-before-submit persists a tombstone; cancellation during preparation prevents the atomic dispatch gate from opening.

Long requests do not block `CancelRun`: the canonical reference client opens a separate pipe connection for each request. Cancellation acknowledgment does not imply a terminal result or a released document lease. A lost response, Router restart, or missing `GetRun` record remains unresolved; recovery only queries the original UUID and retransmits saved results. It never redispatches from a saved intent. A pending execution that expired while Connector was offline is rejected as never dispatched.

Full original typed results and successful response frames are saved locally before normalization or upload. `GetRun` snapshots are also retained as local observations. Query-only recovery is always incomplete because it cannot prove recovery of Sequence/Compose typed data. Results are retransmitted until `result.stored` confirms the execution and revision; a lost confirmation never repeats a host operation. Upload tickets and completed artifact identities are durable. An expired upload may be replaced only after the cloud explicitly confirms that it expired before completion.

## Router and artifact mapping

Build generates `src/generated/router-client.ts` directly from `skills/aimo/scripts/aimo-router-client.ts`, checks byte parity with `clients/ts/aimo-router-client.ts`, and records SHA-256 provenance. It adds a generated-file compiler directive, but otherwise keeps the canonical source body unchanged. Do not edit the generated copy.

Discovery uses Router `Status`, `ListInstances`, and Router-local `DescribeCapabilities`. A selected host is described through `describe_capabilities@1.0.0` on a real Rhino document in that exact host instance, including when the selected target is Grasshopper. Missing/unresponsive IDs are not invented; generation remains absent when not observed. Untargeted discovery returns device targets and the Router catalog, with host capabilities partial/unknown. A targeted discovery supplies the selected host catalog and real lane state. The current discovery response does not enumerate GH component IDs; a component selector must come from a prior actual operation/report, and the host still validates it.

Operation inputs are validated against the exact live JSON Schema and exact name/version/source/scope. Code is downloaded only from its immutable `codeArtifactRef`. `host_handle` is preserved for Execute; Sequence/Compose reject that branch because v3 cannot carry it. Selector/document/component IDs, `agentId`, and `conversationId` retain their original values (`conversationId` is trace-only on the Router side: it attributes a run and never locks, reserves or transfers a target, lease, queue slot or session). Compose requests an in-memory generated result (`outputPath` empty).

Current v3 sequences have no per-step scope field. This adapter supports Rhino document operation/code sequences, GH document operation sequences, and GH component code sequences. It refuses mixed GH operation/code sequences before dispatch because those runtime scopes do not preserve the same component lock. `ComponentApply` requires an explicit GH component selector and an advertised GH code lane; `ComponentScaffold` returns generated code without asking Router to write a caller-provided output path.

File bindings are an explicit adapter policy, not a heuristic that makes every `*Path` parameter writable. The pinned `1.0.0` input policies permit Router-local `gh_read_gh_file` `/FilePath` (`.gh/.ghx`), host `gh_open_document` `/Path` (`.gh/.ghx`), host `open_document` `/Path` (`.3dm`), and optional host `new_document` `/TemplatePath` (`.3dm`). Each policy also verifies the observed source, scope, exact version and string schema field. `new_document` keeps its empty/default template behavior; a nonempty template requires a binding. Unbound file paths and arbitrary parameter-path replacement are refused. Input downloads verify metadata/ref/project, ticket/ref/hash/size, bounded transferred bytes, and persisted bytes; filenames are generated within the execution workspace and preserve recognized file extensions.

The remote usable catalog omits `gh_scan_gh_folder` (no directory-input contract) and unverified versions/scopes of pinned file operations. Native output (`save_document` / `gh_save_document@1.1.0` with a Path, the pre-9.4 `save_document_as` / `gh_save_document_as@1.0.0`, and the two snapshot exports) is admitted only as a single operation with `Path=aimo-managed-output` and a `managedOutput`; the Connector allocates the output file, and any other Path is refused. An in-place save (no Path) needs no binding. A filtered catalog is explicitly partial; published operation descriptions explain applicable binding and sequence limits. An explicitly submitted blocked operation returns `connector_operation_unsupported`. Every sequence step is prepared and checked before its single Router dispatch, so a blocked later step cannot be discovered only after earlier steps execute. Other filesystem operations require an additional reviewed policy.

Server responses use the shared additive `assertResponse` reader, including welcome, pairing credentials, artifact metadata/tickets and server diagnostic/heartbeat envelopes. Submitted commands, result acknowledgments and all Connector-produced messages remain strictly validated by `assertContract`.

Outputs include extracted PNG previews, redacted managed JSON for typed results, returned script values and composed code, plus explicit `OutputPath` files confined to that execution's workspace. A response path does not authorize reading a different local file. Paths and inline binary data are removed from public summaries/structured artifacts; full originals remain in the journal. If artifact delivery fails, the actual host outcome remains visible and completeness stays incomplete. No success percentage or host-idle observation is fabricated.

## Integration seams for a real cloud and fake Router

Public exports from `@aimo/connector` include `Journal`, `ConnectorEngine`, `DeviceSession`, `RouterAdapter`, `CloudArtifacts`, and their local port types. Production starts `ConnectorChannel`; tests can attach `DeviceSession` to an actual local WebSocket without invoking the Windows-only CLI:

```ts
import { Journal, ConnectorEngine, DeviceSession } from '@aimo/connector';

const journal = new Journal(testDatabase, 'integration-device', true);
const engine = new ConnectorEngine(credentials.deviceId, journal, fakeExecutionAdapter);
const session = new DeviceSession({
  credentials,
  cloudUrl: cloudPublicOrigin,
  connectorInstanceId: crypto.randomUUID(),
  engine,
}, text => socket.send(text));

socket.on('open', () => socket.send(JSON.stringify(session.hello())));
socket.on('message', async bytes => {
  const wasWelcomed = session.epoch !== null;
  await session.receive(bytes.toString());
  if (!wasWelcomed && session.epoch) await engine.recover();
});
socket.on('close', () => session.close());
```

`fakeExecutionAdapter` implements the exported `ExecutionAdapter`: `prepare`, `dispatch` (returns `{value, frame?}`), `discover`, `router.getRun/cancelRun`, and `artifacts.download/upload`. Alternatively pass a `RouterPort` fake into the real `RouterAdapter` to test discovery/target/schema mapping too. `CloudArtifacts` accepts an optional last `fetcher` argument. For an HTTP-only integration listener, tests may use a logical HTTPS public origin and translate that origin to the actual loopback test listener inside `fetcher`, forwarding method, body, and bearer headers unchanged; production has no HTTP/TLS bypass option. Relative upload/download ticket URLs are supported and remain restricted to the paired origin.

## Acceptance limits

Linux tests exercise real SQLite persistence, current generated protocol validation, Router mapping with a fake endpoint, dispatch/cancel races, response loss, artifact hashes/paths, and WebSocket session semantics. They do not prove Windows ACL execution, real WSS certificate/deployment behavior, live Rhino/Grasshopper effects, P0 host lease/quiescence behavior, or Pi/model completion. Those Windows and real cloud acceptance items remain pending until bounded real-machine evidence exists.
