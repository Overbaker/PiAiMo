// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { assertContract, executionDigest } from '@aimo/contracts';
import type { Artifact, ArtifactRef, ConnectorCredentials, DeviceEnvelope, ExecutionResult, Run, RunIntent, SessionRunContext } from '@aimo/contracts';
import { CloudHttp } from '../../apps/cloud/src/http.js';
import { AiMoSessionService } from '../../apps/cloud/src/sessions.js';
import { credentialHash } from '../../apps/cloud/src/auth.js';
import { projectTranscript } from '../../apps/cloud/src/pi.js';
import type { PiCallbacks, PiFactory, PiOpenOptions, PiSession } from '../../apps/cloud/src/pi.js';
import { CloudArtifacts, contentHash } from '../../apps/connector/src/artifacts.js';
import { Journal } from '../../apps/connector/src/journal.js';
import { ConnectorEngine } from '../../apps/connector/src/engine.js';
import { DeviceSession } from '../../apps/connector/src/channel.js';
import { RouterAdapter } from '../../apps/connector/src/router.js';
import type { RouterPort } from '../../apps/connector/src/router.js';

const uid = (): string => randomUUID();
const timestamp = (): string => new Date().toISOString();
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const ghInput = Buffer.from('bounded fake GH archive bytes for RouterPort fixture');
const logicalOrigin = 'https://integration.aimo.test';

class Gate {
  private resolve!: () => void;
  readonly promise = new Promise<void>(resolve => { this.resolve = resolve; });
  release(): void { this.resolve(); }
  async wait(signal?: AbortSignal): Promise<void> {
    if (!signal) return this.promise;
    if (signal.aborted) throw new Error('Test model aborted');
    return new Promise((resolve, reject) => {
      const abort = () => { signal.removeEventListener('abort', abort); reject(new Error('Test model aborted')); };
      signal.addEventListener('abort', abort, { once: true });
      void this.promise.then(() => { signal.removeEventListener('abort', abort); resolve(); });
    });
  }
}
async function eventually(check: () => boolean, description: string, timeout = 7000): Promise<void> {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() >= end) throw new Error('Timed out: ' + description);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

/** The only model replacement; all product/session/execution transports below are real implementations. */
class ScriptedPi implements PiFactory {
  prompts = 0;
  constructor(readonly script: (callbacks: PiCallbacks, signal: AbortSignal, context: SessionRunContext) => Promise<void>) {}
  history(path: string) { return projectTranscript(path); }
  async open(options: PiOpenOptions): Promise<PiSession> {
    const abort = new AbortController();
    if (!existsSync(options.transcriptPath)) writeFileSync(options.transcriptPath, JSON.stringify({ type: 'session', id: uid(), version: 3, timestamp: timestamp(), cwd: options.workingDirectory }) + '\n');
    const append = (entry: unknown) => appendFileSync(options.transcriptPath, JSON.stringify(entry) + '\n');
    return {
      prompt: async (text, context) => {
        this.prompts++;
        append({ type: 'custom', id: uid(), customType: 'aimo.run', data: { runId: context.runId } });
        append({ type: 'message', id: uid(), timestamp: timestamp(), message: { role: 'user', content: text } }); options.callbacks.syncHistory(); options.callbacks.modelTurn();
        await this.script(options.callbacks, abort.signal, context);
        append({ type: 'message', id: uid(), timestamp: timestamp(), message: { role: 'assistant', content: [{ type: 'text', text: 'Both observed results have been checked.' }] } }); options.callbacks.syncHistory();
      },
      abort: async () => abort.abort(),
      dispose() {},
    };
  }
}

function success(runId: string, index: number): Record<string, unknown> {
  return { RunId: runId, Status: 'Succeeded', Success: true, ErrorCode: '', ErrorDetail: '', Summary: 'Read C:\\Users\\designer\\private-input.gh', CompilationPhase: 'None', CompileSucceeded: false, CompileDiagnostics: [], Effects: null, TargetInfo: null, TargetHandle: '', Warnings: [], Payload: { ResultIndex: index, DocumentPath: 'C:\\Users\\designer\\private-input.gh', ...(index === 2 ? { PngBase64: png.toString('base64') } : {}) } };
}

/** The only execution-host replacement; RouterAdapter still builds the actual canonical v3 frames. */
class FixtureRouter implements RouterPort {
  readonly calls: Record<string, unknown>[] = [];
  readonly frames: Record<string, unknown>[] = [];
  readonly cancelled: string[] = [];
  readonly queries: string[] = [];
  readonly terminals = new Map<string, Record<string, unknown>>();
  executionGate?: Gate;
  status = async () => ({ State: 'Ready' });
  listInstances = async () => [];
  describeCapabilities = async () => ({ CatalogHash: 'actual-fixture-catalog', Operations: [
    { Name: 'gh_read_gh_file', Version: '1.0.0', Scope: 'Host', ParameterSchema: JSON.stringify({ type: 'object', additionalProperties: false, properties: { FilePath: { type: 'string' } }, required: ['FilePath'] }) },
    { Name: 'test_preview', Version: '1.0.0', Scope: 'Host', ParameterSchema: JSON.stringify({ type: 'object', additionalProperties: false, properties: { value: { type: 'number' } }, required: ['value'] }) },
  ] });
  execute = async (request: Record<string, unknown>) => {
    this.calls.push(structuredClone(request)); const index = this.calls.length;
    if (request.operation === 'gh_read_gh_file') {
      const local = (request.parameters as Record<string, unknown>).FilePath;
      assert.equal(typeof local, 'string'); assert.deepEqual(readFileSync(local as string), ghInput);
    }
    await this.executionGate?.wait();
    const report = success(String(request.runId), index); this.terminals.set(String(request.runId), report); return report;
  };
  call = async (frame: Record<string, unknown>) => {
    this.frames.push(structuredClone(frame)); assert.equal(frame.v, 3); assert.equal(frame.verb, 'Execute');
    const report = await this.execute((frame.execute as { run: Record<string, unknown> }).run);
    return { V: 3, Kind: 'Result', RequestId: frame.requestId, RunId: report.RunId, Execution: report };
  };
  sequence = async () => { throw new Error('Sequence is outside this integration fixture'); };
  compose = async () => { throw new Error('Compose is outside this integration fixture'); };
  getRun = async (runId: string) => { this.queries.push(runId); return this.terminals.has(runId) ? { RunId: runId, State: 'Completed', Report: this.terminals.get(runId) } : { RunId: runId, State: 'Running', Report: null }; };
  cancelRun = async (runId: string) => { this.cancelled.push(runId); return 'CancelAccepted'; };
}

async function rig(script: ScriptedPi['script'], options: { dropResultAcknowledgements?: boolean } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-cloud-connector-integration-'));
  const pi = new ScriptedPi(script);
  const service = new AiMoSessionService({ dataDirectory: join(directory, 'cloud'), initialize: true, publicUrl: logicalOrigin, accounts: [{ principalId: 'integration-user', accountName: 'designer', displayName: 'Designer', credentialHash: credentialHash('test-only-credential') }], piFactory: pi });
  const http = new CloudHttp(service, { publicUrl: logicalOrigin }); await http.listen(0);
  const resources: { journal?: Journal; engine?: ConnectorEngine; socket?: WebSocket } = {};
  try {
  const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const baseUrl = 'http://127.0.0.1:' + address.port;
  let cookie = ''; let csrfToken = '';
  const json = async <T = Record<string, unknown>>(path: string, method = 'GET', body?: unknown): Promise<{ status: number; value: T }> => {
    const response = await fetch(new URL(path, baseUrl), { method, signal: AbortSignal.timeout(7000), headers: { ...(cookie ? { Cookie: cookie, 'X-CSRF-Token': csrfToken } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (path === '/api/v1/auth/session' && method === 'POST') cookie = response.headers.get('set-cookie')!.split(';')[0]!;
    const value = response.status === 204 ? undefined : await response.json();
    return { status: response.status, value: value as T };
  };
  const login = await json<{ csrfToken: string }>('/api/v1/auth/session', 'POST', { accountName: 'designer', credential: 'test-only-credential' }); assert.equal(login.status, 200); csrfToken = login.value.csrfToken;
  const project = await json<{ projectId: string; defaultBoardId: string }>('/api/v1/projects', 'POST', { name: 'Cross-component project' }); assert.equal(project.status, 201);
  const pairing = await json<{ pairingId: string; pairingCode: string }>('/api/v1/device-pairings', 'POST', { displayName: 'Real protocol test Connector' }); assert.equal(pairing.status, 201);
  const connectorInstanceId = uid();
  const paired = await json<ConnectorCredentials>('/connector/v1/pair', 'POST', { ...pairing.value, expiresAt: undefined, connectorInstanceId, connectorVersion: '0.1.0', deviceIdentity: 'integration-connector' }); assert.equal(paired.status, 201, JSON.stringify(paired.value));
  const credentials = paired.value;
  const journal = new Journal(join(directory, 'connector.sqlite'), credentials.deviceId, true); resources.journal = journal;
  const transfers: Array<{ path: string; method: string }> = [];
  // Only the test seam maps logical HTTPS to a loopback HTTP listener. Production remains HTTPS/WSS only.
  const fetcher: typeof fetch = async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : String(input)); assert.equal(target.origin, logicalOrigin);
    transfers.push({ path: target.pathname, method: init?.method ?? 'GET' });
    return fetch(new URL(target.pathname + target.search, baseUrl), init);
  };
  const artifacts = new CloudArtifacts(logicalOrigin, credentials.deviceCredential, join(directory, 'connector-workspace'), journal, 64 * 1024 * 1024, fetcher);
  const router = new FixtureRouter(); const adapter = new RouterAdapter(credentials.deviceId, router, artifacts); const engine = new ConnectorEngine(credentials.deviceId, journal, adapter); resources.engine = engine;
  const socket = new WebSocket(baseUrl.replace('http:', 'ws:') + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
  resources.socket = socket;
  const clientEnvelopes: DeviceEnvelope[] = []; const serverEnvelopes: DeviceEnvelope[] = []; const protocolErrors: unknown[] = [];
  const device = new DeviceSession({ credentials, cloudUrl: logicalOrigin, connectorInstanceId, engine }, text => {
    const message = JSON.parse(text); if (message.schemaVersion === 'aimo/v1') clientEnvelopes.push(assertContract<DeviceEnvelope>('DeviceEnvelope', message));
    if (socket.readyState === WebSocket.OPEN) socket.send(text);
  });
  const pendingMessages = new Set<Promise<void>>(); let welcomed = false;
  socket.on('open', () => socket.send(JSON.stringify(device.hello())));
  socket.on('message', bytes => {
    const decoded = JSON.parse(bytes.toString()); if (decoded.schemaVersion === 'aimo/v1') serverEnvelopes.push(assertContract<DeviceEnvelope>('DeviceEnvelope', decoded));
    if (options.dropResultAcknowledgements && decoded.kind === 'result.stored') return;
    const promise = device.receive(bytes.toString()).then(async () => { if (!welcomed && device.epoch) { welcomed = true; await engine.recover(); } }).catch(error => { protocolErrors.push(error); });
    pendingMessages.add(promise); void promise.finally(() => pendingMessages.delete(promise));
  });
  socket.on('error', error => protocolErrors.push(error)); socket.on('close', () => device.close());
  await eventually(() => !!device.epoch || !!protocolErrors.length, 'authenticated Connector welcome'); assert.deepEqual(protocolErrors, []);
  const targets = await json<{ targets: Array<{ target: unknown }> }>('/api/v1/devices/' + credentials.deviceId + '/targets?projectId=' + project.value.projectId); assert.equal(targets.status, 200);
  assert.ok(targets.value.targets.some(value => (value.target as { kind: string }).kind === 'router_local'));
  const conversation = await json<{ conversationId: string }>('/api/v1/projects/' + project.value.projectId + '/conversations', 'POST', { title: 'Integrated two-operation task', selectedTarget: { kind: 'router_local', deviceId: credentials.deviceId } }); assert.equal(conversation.status, 201);
  const intent = (inputArtifactRefs: ArtifactRef[] = []): RunIntent => ({ clientRequestId: uid(), intent: 'Read the selected GH archive, then produce a preview.', boardId: project.value.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs, selectionRefs: [], annotations: [], selectedTarget: { kind: 'router_local', deviceId: credentials.deviceId } });
  const uploadInput = async (): Promise<ArtifactRef> => {
    const ticket = await json<{ uploadId: string; uploadUrl: string; uploadToken: string }>('/api/v1/projects/' + project.value.projectId + '/uploads', 'POST', { name: 'reference.gh', mediaType: 'application/octet-stream', size: ghInput.length, kind: 'file', purpose: 'execution_input', parentRefs: [] }); assert.equal(ticket.status, 201);
    const received = await fetch(new URL(ticket.value.uploadUrl, baseUrl), { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.value.uploadToken }, body: ghInput }); assert.equal(received.status, 200);
    const completed = await json<{ artifactRef: ArtifactRef }>('/api/v1/uploads/' + ticket.value.uploadId + '/complete', 'POST', { size: ghInput.length, contentHash: contentHash(ghInput) }); assert.equal(completed.status, 200); return completed.value.artifactRef;
  };
  const run = (runId: string): Run => service.store.require<{ run: Run }>('run', runId).run;
  const assertNoProtocolErrors = () => { assert.deepEqual(protocolErrors, []); const failures = [...clientEnvelopes, ...serverEnvelopes].filter(e => e.kind === 'error'); assert.deepEqual(failures, [], JSON.stringify(failures)); };
  const close = async () => {
    router.executionGate?.release(); await engine.drain();
    device.close(); socket.terminate(); await Promise.all([...pendingMessages]);
    await http.close(); journal.close(); rmSync(directory, { recursive: true, force: true });
  };
  return { directory, service, http, pi, baseUrl, cookie: () => cookie, json, project: project.value, conversation: conversation.value, credentials, journal, engine, router, artifacts, transfers, clientEnvelopes, serverEnvelopes, device, socket, intent, uploadInput, run, assertNoProtocolErrors, close };
  } catch (error) {
    resources.socket?.terminate(); await resources.engine?.drain(); await http.close(); resources.journal?.close(); rmSync(directory, { recursive: true, force: true }); throw error;
  }
}

test('H1–H7 real cloud/Connector transport runs two operations after browser disconnect, transfers artifacts and preserves IDs', { timeout: 10_000 }, async () => {
  const firstFinished = new Gate(); const allowSecond = new Gate(); const results: ExecutionResult[] = [];
  const app = await rig(async (callbacks, signal, context) => {
    const ref = context.authorizedArtifactRefs[0]!;
    results.push(await callbacks.execute('read-archive-tool', { kind: 'operation', name: 'gh_read_gh_file', version: '1.0.0', parameters: { FilePath: '' } }, [{ artifactRef: ref, slot: { kind: 'parameter', pointer: '/FilePath' } }], signal) as ExecutionResult);
    firstFinished.release(); await allowSecond.wait(signal);
    results.push(await callbacks.execute('preview-tool', { kind: 'operation', name: 'test_preview', version: '1.0.0', parameters: { value: 2 } }, [], signal) as ExecutionResult);
    await callbacks.complete('Verified two actual Router reports and delivered preview bytes.', results.flatMap(result => result.snapshot.artifactRefs));
  });
  try {
    const ref = await app.uploadInput(); const intent = app.intent([ref]);
    const accepted = await app.json<{ runId: string }>('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', intent); assert.equal(accepted.status, 202);
    const browser = new AbortController(); const events = await fetch(app.baseUrl + '/api/v1/conversations/' + app.conversation.conversationId + '/events?after=0', { headers: { Cookie: app.cookie() }, signal: browser.signal }); assert.equal(events.status, 200);
    const reader = events.body!.getReader(); assert.ok((await reader.read()).value?.length);
    await eventually(() => results.length === 1, 'first result reaches the cloud before browser closes');
    browser.abort(); await reader.cancel().catch(() => {});
    assert.equal(app.router.calls.length, 1);
    const duplicate = await app.json<{ runId: string }>('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', intent); assert.equal(duplicate.value.runId, accepted.value.runId); assert.equal(app.pi.prompts, 1);
    allowSecond.release(); await eventually(() => app.run(accepted.value.runId).phase === 'terminal', 'second cloud tool loop completes without browser');
    assert.equal(app.run(accepted.value.runId).outcome, 'succeeded', JSON.stringify(app.run(accepted.value.runId))); assert.equal(app.router.calls.length, 2); assert.equal(app.journal.all().length, 2);
    await eventually(() => app.journal.unsettled().length === 0, 'both result revisions acknowledged');
    const rows = app.journal.all();
    for (const row of rows) {
      assert.equal(row.submit!.projectId, app.project.projectId); assert.equal(row.submit!.conversationId, app.conversation.conversationId); assert.equal(row.submit!.runId, accepted.value.runId);
      assert.equal(row.raw!.RunId, row.snapshot.routerRunId); assert.equal(row.prepared!.request.runId, row.snapshot.routerRunId); assert.equal(row.rawFrame!.RequestId, row.prepared!.frame!.requestId);
      assert.equal(await executionDigest(row.submit!), row.submit!.requestDigest); assert.equal(row.acknowledgedRevision, row.snapshot.revision);
      const publicResult = await app.json<ExecutionResult>('/api/v1/executions/' + row.executionId); assert.equal(publicResult.status, 200); assertContract('ExecutionResult', publicResult.value);
      assert.equal(publicResult.value.report!.summary.includes('C:\\Users'), false); assert.equal(publicResult.value.sourceEvidence, 'router_response');
      assert.ok(app.clientEnvelopes.some(e => e.kind === 'execution.received' && e.payload.executionId === row.executionId));
      assert.ok(app.serverEnvelopes.some(e => e.kind === 'result.stored' && e.payload.executionId === row.executionId));
    }
    const available = await app.json<{ artifacts: Artifact[] }>('/api/v1/projects/' + app.project.projectId + '/artifacts'); assert.equal(available.status, 200);
    const preview = available.value.artifacts.find(a => a.kind === 'image'); assert.ok(preview);
    const ticket = await app.json<{ downloadUrl: string; contentHash: string }>('/api/v1/artifacts/' + preview.artifactId + '/download-ticket', 'POST', { version: preview.version, purpose: 'download' }); assert.equal(ticket.status, 200);
    const bytes = Buffer.from(await (await fetch(new URL(ticket.value.downloadUrl, app.baseUrl))).arrayBuffer()); assert.deepEqual(bytes, png); assert.equal(contentHash(bytes), ticket.value.contentHash);
    const structured = available.value.artifacts.filter(a => a.kind === 'json'); assert.equal(structured.length, 2);
    const dataTicket = await app.json<{ downloadUrl: string }>('/api/v1/artifacts/' + structured[1]!.artifactId + '/download-ticket', 'POST', { version: 1, purpose: 'download' });
    const payload = await (await fetch(new URL(dataTicket.value.downloadUrl, app.baseUrl))).json() as Record<string, unknown>; assert.equal(payload.DocumentPath, '[managed locally]'); assert.equal(payload.PngBase64, '[managed locally]');
    assert.ok(app.transfers.some(t => t.path.startsWith('/api/v1/artifact-content/') && t.method === 'GET')); assert.ok(app.transfers.some(t => t.path.endsWith('/complete') && t.method === 'POST'));
    app.assertNoProtocolErrors();
  } finally { allowSecond.release(); firstFinished.release(); await app.close(); }
});

test('H2/H4 cancellation before model dispatch creates no Connector execution', { timeout: 10_000 }, async () => {
  const modelGate = new Gate();
  const app = await rig(async (callbacks, signal) => { await modelGate.wait(signal); await callbacks.execute('must-not-dispatch', { kind: 'operation', name: 'test_preview', version: '1.0.0', parameters: { value: 2 } }, [], signal); });
  try {
    const accepted = await app.json<{ runId: string }>('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', app.intent()); assert.equal(accepted.status, 202);
    await eventually(() => app.pi.prompts === 1, 'model begins waiting');
    const cancel = await app.json<Run>('/api/v1/runs/' + accepted.value.runId + '/cancel', 'POST', { clientRequestId: uid() }); assert.equal(cancel.status, 202);
    await eventually(() => app.run(accepted.value.runId).phase === 'terminal', 'model cancellation confirmed');
    assert.equal(app.run(accepted.value.runId).outcome, 'cancelled'); assert.equal(app.journal.all().length, 0); assert.equal(app.router.calls.length, 0); assert.equal(app.router.cancelled.length, 0); app.assertNoProtocolErrors();
  } finally { modelGate.release(); await app.close(); }
});

test('H4/H5 cancel uses independent Router control while actual dispatch response is gated; ACK does not promote terminal', { timeout: 10_000 }, async () => {
  const executionGate = new Gate();
  const app = await rig(async (callbacks, signal) => { await callbacks.execute('inflight-tool', { kind: 'operation', name: 'test_preview', version: '1.0.0', parameters: { value: 2 } }, [], signal); });
  app.router.executionGate = executionGate;
  try {
    const accepted = await app.json<{ runId: string }>('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', app.intent()); assert.equal(accepted.status, 202);
    await eventually(() => app.router.calls.length === 1, 'Router execution reaches gated response');
    const row = app.journal.all()[0]!;
    const cancel = await app.json<Run>('/api/v1/runs/' + accepted.value.runId + '/cancel', 'POST', { clientRequestId: uid() }); assert.equal(cancel.status, 202);
    await eventually(() => app.router.cancelled.length >= 1 && app.clientEnvelopes.some(e => e.kind === 'execution.cancelAck'), 'independent cancellation ACK');
    assert.deepEqual(new Set(app.router.cancelled), new Set([row.snapshot.routerRunId!]));
    assert.equal(app.journal.get(row.executionId)!.snapshot.outcome, 'unknown'); assert.equal(app.run(accepted.value.runId).phase, 'cancelling'); assert.equal(app.run(accepted.value.runId).outcome, null);
    executionGate.release(); await eventually(() => app.run(accepted.value.runId).phase === 'terminal', 'late actual result completes cancellation tracking');
    assert.equal(app.run(accepted.value.runId).outcome, 'cancelled'); assert.equal(app.run(accepted.value.runId).executionSummaries[0]!.outcome, 'succeeded'); assert.equal(app.router.calls.length, 1);
    await eventually(() => app.journal.unsettled().length === 0, 'late result acknowledged'); assert.equal(app.journal.all().length, 1); assert.equal(app.journal.get(row.executionId)!.raw!.RunId, row.snapshot.routerRunId);
    app.assertNoProtocolErrors();
  } finally { executionGate.release(); await app.close(); }
});

test('H4/H7 lost result ACK survives authenticated reconnect with result retransmission and zero new Router dispatches', { timeout: 10_000 }, async () => {
  const app = await rig(async (callbacks, signal) => {
    const result = await callbacks.execute('ack-loss-tool', { kind: 'operation', name: 'test_preview', version: '1.0.0', parameters: { value: 2 } }, [], signal) as ExecutionResult;
    await callbacks.complete('Verified preserved original result.', result.snapshot.artifactRefs);
  }, { dropResultAcknowledgements: true });
  let reconnected: WebSocket | undefined; let resumed: DeviceSession | undefined;
  const received: Promise<void>[] = []; const errors: unknown[] = [];
  try {
    const accepted = await app.json<{ runId: string }>('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', app.intent()); assert.equal(accepted.status, 202);
    await eventually(() => app.run(accepted.value.runId).phase === 'terminal' && app.serverEnvelopes.some(e => e.kind === 'result.stored'), 'cloud commits result before dropped confirmation');
    assert.equal(app.run(accepted.value.runId).outcome, 'succeeded'); assert.equal(app.router.calls.length, 1); assert.equal(app.journal.unsettled().length, 1);
    const before = app.journal.all()[0]!; const beforeCursor = app.service.store.cursor(app.conversation.conversationId); const oldEpoch = app.device.epoch;
    app.device.close(); app.socket.terminate();
    reconnected = new WebSocket(app.baseUrl.replace('http:', 'ws:') + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + app.credentials.deviceCredential } });
    resumed = new DeviceSession({ credentials: app.credentials, cloudUrl: logicalOrigin, connectorInstanceId: uid(), engine: app.engine }, text => { if (reconnected!.readyState === WebSocket.OPEN) reconnected!.send(text); });
    let recovered = false;
    reconnected.on('open', () => reconnected!.send(JSON.stringify(resumed!.hello())));
    reconnected.on('error', error => errors.push(error));
    reconnected.on('message', bytes => {
      const work = resumed!.receive(bytes.toString()).then(async () => { if (!recovered && resumed!.epoch) { recovered = true; await app.engine.recover(); } }).catch(error => { errors.push(error); }); received.push(work);
    });
    await eventually(() => recovered && app.journal.unsettled().length === 0, 'retransmitted result acknowledgement');
    assert.notEqual(resumed.epoch, oldEpoch); assert.equal(app.router.calls.length, 1); assert.equal(app.journal.all().length, 1); assert.equal(app.pi.prompts, 1);
    assert.equal(app.journal.get(before.executionId)!.snapshot.routerRunId, before.snapshot.routerRunId);
    assert.equal(app.journal.get(before.executionId)!.raw!.RunId, before.raw!.RunId);
    assert.equal(app.service.store.cursor(app.conversation.conversationId), beforeCursor, 'Duplicate result must not append duplicate product state events');
    assert.deepEqual(errors, []); app.assertNoProtocolErrors();
  } finally { resumed?.close(); reconnected?.terminate(); await Promise.all(received); await app.close(); }
});
