// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Restartable Cloud + Connector rig over the real HTTP/SSE service, authenticated WebSocket, both
// SQLite stores and the real Connector engine. Only the model (ScriptedPi) and the Windows Router
// transport (a RouterPort fixture) are stand-ins. Used by the 1.3 conformance and 6.4 fault tests.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { assertContract } from '@aimo/contracts';
import type { ConnectorCredentials, DeviceEnvelope, Run, RunIntent, SessionRunContext } from '@aimo/contracts';
import { CloudHttp } from '../../../apps/cloud/src/http.js';
import { AiMoSessionService } from '../../../apps/cloud/src/sessions.js';
import { credentialHash } from '../../../apps/cloud/src/auth.js';
import { projectTranscript } from '../../../apps/cloud/src/pi.js';
import type { PiCallbacks, PiFactory, PiOpenOptions, PiSession } from '../../../apps/cloud/src/pi.js';
import type { ExecutionRecord } from '../../../apps/cloud/src/records.js';
import { CloudArtifacts } from '../../../apps/connector/src/artifacts.js';
import { Journal } from '../../../apps/connector/src/journal.js';
import { ConnectorEngine } from '../../../apps/connector/src/engine.js';
import { DeviceSession } from '../../../apps/connector/src/channel.js';
import { RouterAdapter } from '../../../apps/connector/src/router.js';
import type { RouterPort } from '../../../apps/connector/src/router.js';

export const uid = (): string => randomUUID();
const timestamp = (): string => new Date().toISOString();
const logicalOrigin = 'https://integration.aimo.test';

export class Gate {
  private resolve!: () => void;
  readonly promise = new Promise<void>(resolve => { this.resolve = resolve; });
  release(): void { this.resolve(); }
}
export async function eventually(check: () => boolean, description: string, timeout = 8000): Promise<void> {
  const end = Date.now() + timeout;
  while (!check()) {
    if (Date.now() >= end) throw new Error('Timed out: ' + description);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

export type Script = (callbacks: PiCallbacks, signal: AbortSignal, context: SessionRunContext) => Promise<void>;
/** The only model replacement. A Cloud restart gets a new instance, as a new process would. */
export class ScriptedPi implements PiFactory {
  prompts = 0;
  constructor(readonly script: Script) {}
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
        append({ type: 'message', id: uid(), timestamp: timestamp(), message: { role: 'assistant', content: [{ type: 'text', text: 'Checked.' }] } }); options.callbacks.syncHistory();
      },
      abort: async () => abort.abort(),
      dispose() {},
    };
  }
}

export const report = (runId: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ RunId: runId, Status: 'Succeeded', Success: true, ErrorCode: '', ErrorDetail: '', Summary: 'Fixture write applied.', CompilationPhase: 'None', CompileSucceeded: false, CompileDiagnostics: [], Effects: null, TargetInfo: null, TargetHandle: '', Warnings: [], Payload: null, ...extra });

/**
 * Router-local fixture with explicit fault controls. `sever()` models a process that died: every
 * pending call is abandoned for good. `writes` counts calls that reached the host side.
 */
export class FaultRouter implements RouterPort {
  readonly writes: Array<{ runId: string; startedUtc: string }> = [];
  readonly queries: string[] = [];
  readonly cancelled: string[] = [];
  readonly terminals = new Map<string, Record<string, unknown>>();
  startedUtc = '2026-09-25T00:00:00.0000001+00:00';
  gate?: Gate;
  /** After the host ran the call, the reply is lost instead of returned. */
  dropReply = false;
  /** GetRun of an unknown run: RunNotFound (true, e.g. after restart/eviction) or Running. */
  forgetRuns = false;
  running = new Set<string>();
  private generation = 0;
  private callers = 0;
  /** Observed Rhino hosts; each has one document and a Ready AiMo.Rhino lane. */
  instances: Array<{ hostInstanceId: string; documentId: string }> = [];
  status = async () => ({ State: 'Listening', StartedUtc: this.startedUtc });
  listInstances = async () => this.instances.map(instance => ({ HostInstanceId: instance.hostInstanceId, Kind: 'Rhino', State: 'Ready', Documents: [{ DocumentId: instance.documentId, DisplayName: 'Fixture document', SolverState: 'Idle' }], Lanes: [{ Name: 'AiMo.Rhino', State: 'Ready' }] }));
  describeCapabilities = async () => ({ CatalogHash: 'fault-router', Operations: [
    { Name: 'fixture_write', Version: '1.0.0', Scope: 'Host', Mutability: 'Mutating', ParameterSchema: JSON.stringify({ type: 'object', additionalProperties: false, properties: { value: { type: 'number' } }, required: ['value'] }) },
  ] });
  execute = async (request: Record<string, unknown>) => {
    if (request.operationName === 'describe_capabilities') return report(String(request.runId), { Payload: { Operations: [
      { Name: 'fixture_doc_read', Version: '1.0.0', Scope: 'RhinoDocument', TargetKind: 'Rhino', Mutability: 'ReadOnly', ParameterSchema: JSON.stringify({ type: 'object', additionalProperties: false, properties: {} }) },
    ] } });
    const generation = this.generation; const caller = this.callers; const runId = String(request.runId);
    this.writes.push({ runId, startedUtc: this.startedUtc }); this.running.add(runId);
    await this.gate?.promise;
    const never = new Promise<Record<string, unknown>>(() => undefined);
    if (generation !== this.generation) return never; // The Router process died with the run.
    this.running.delete(runId);
    const result = report(runId); this.terminals.set(runId, result);
    if (caller !== this.callers) return never; // The run finished; its caller's pipe is gone.
    if (this.dropReply) throw new Error('reply lost after the host applied the write');
    return result;
  };
  /** The calling Connector process died: its pending replies go nowhere, the Router keeps running. */
  abandonCallers(): void { this.callers++; }
  /** Reference-client path: the persisted v3 frame goes out, the full Result frame comes back. */
  call = async (frame: Record<string, unknown>) => {
    assert.equal(frame.v, 3); assert.equal(frame.verb, 'Execute');
    const execution = await this.execute((frame.execute as { run: Record<string, unknown> }).run);
    return { V: 3, Kind: 'Result', RequestId: frame.requestId, RunId: execution.RunId, Execution: execution };
  };
  sequence = async () => { throw new Error('Sequence is outside this fixture'); };
  compose = async () => { throw new Error('Compose is outside this fixture'); };
  getRun = async (runId: string) => {
    this.queries.push(runId);
    if (this.terminals.has(runId)) return { RunId: runId, State: 'Completed', Report: this.terminals.get(runId) };
    if (this.running.has(runId) && !this.forgetRuns) return { RunId: runId, State: 'Running', Report: null };
    throw Object.assign(new Error('RunNotFound'), { code: 'RunNotFound' });
  };
  cancelRun = async (runId: string) => { this.cancelled.push(runId); return this.terminals.has(runId) ? 'RunAlreadyTerminal' : 'CancelAccepted'; };
  /** A Router restart: new StartedUtc, in-flight calls abandoned, and the run table forgotten. */
  restart(): void { this.generation++; this.startedUtc = '2026-09-25T00:10:00.' + String(this.generation).padStart(7, '0') + '+00:00'; this.running.clear(); this.terminals.clear(); this.forgetRuns = true; }
}

export interface RigOptions { router?: RouterPort; maxConcurrent?: number }
export async function openRig(script: Script, options: RigOptions = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-integration-rig-'));
  const accounts = [{ principalId: 'integration-user', accountName: 'designer', displayName: 'Designer', credentialHash: credentialHash('test-only-credential') }];
  let pi = new ScriptedPi(script);
  let service = new AiMoSessionService({ dataDirectory: join(directory, 'cloud'), initialize: true, publicUrl: logicalOrigin, accounts, piFactory: pi });
  let http = new CloudHttp(service, { publicUrl: logicalOrigin }); await http.listen(0);
  let baseUrl = '';
  const address = () => { const value = http.server.address(); assert.ok(value && typeof value !== 'string'); baseUrl = 'http://127.0.0.1:' + value.port; };
  address();
  let cookie = ''; let csrfToken = '';
  const json = async <T = Record<string, unknown>>(path: string, method = 'GET', body?: unknown): Promise<{ status: number; value: T }> => {
    const response = await fetch(new URL(path, baseUrl), { method, signal: AbortSignal.timeout(8000), headers: { ...(cookie ? { Cookie: cookie, 'X-CSRF-Token': csrfToken } : {}), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (path === '/api/v1/auth/session' && method === 'POST') cookie = response.headers.get('set-cookie')!.split(';')[0]!;
    const value = response.status === 204 ? undefined : await response.json();
    return { status: response.status, value: value as T };
  };
  const login = async () => { const session = await json<{ csrfToken: string }>('/api/v1/auth/session', 'POST', { accountName: 'designer', credential: 'test-only-credential' }); assert.equal(session.status, 200); csrfToken = session.value.csrfToken; };
  let paired: { status: number; value: ConnectorCredentials };
  let project: { projectId: string; defaultBoardId: string };
  try {
    await login();
    project = (await json<{ projectId: string; defaultBoardId: string }>('/api/v1/projects', 'POST', { name: 'Fault project' })).value;
    const pairing = (await json<{ pairingId: string; pairingCode: string }>('/api/v1/device-pairings', 'POST', { displayName: 'Fault Connector' })).value;
    paired = await json<ConnectorCredentials>('/connector/v1/pair', 'POST', { pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, connectorInstanceId: uid(), connectorVersion: '0.1.0', deviceIdentity: 'fault-connector' });
    assert.equal(paired.status, 201, JSON.stringify(paired.value));
  } catch (error) { await http.close(); rmSync(directory, { recursive: true, force: true }); throw error; }
  const credentials = paired.value;
  const journalPath = join(directory, 'connector.sqlite');
  let journal = new Journal(journalPath, credentials.deviceId, true);
  const fetcher: typeof fetch = async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : String(input)); assert.equal(target.origin, logicalOrigin);
    return fetch(new URL(target.pathname + target.search, baseUrl), init);
  };
  const router = options.router ?? new FaultRouter();
  const openEngine = () => new ConnectorEngine(credentials.deviceId, journal, new RouterAdapter(credentials.deviceId, router, new CloudArtifacts(logicalOrigin, credentials.deviceCredential, join(directory, 'connector-workspace'), journal, 64 * 1024 * 1024, fetcher)), options.maxConcurrent ?? 4);
  let engine = openEngine();
  const clientEnvelopes: DeviceEnvelope[] = []; const serverEnvelopes: DeviceEnvelope[] = []; const errors: unknown[] = [];
  let socket: WebSocket | undefined; let device: DeviceSession | undefined; let tamper: ((text: string) => string | null) | undefined;
  const pending = new Set<Promise<void>>();
  const connect = async () => {
    const current = new WebSocket(baseUrl.replace('http:', 'ws:') + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
    const session = new DeviceSession({ credentials, cloudUrl: logicalOrigin, connectorInstanceId: uid(), engine }, text => {
      const outgoing = tamper ? tamper(text) : text; if (outgoing === null) return;
      const message = JSON.parse(outgoing); if (message.schemaVersion === 'aimo/v1') clientEnvelopes.push(message);
      if (current.readyState === WebSocket.OPEN) current.send(outgoing);
    });
    socket = current; device = session; let recovered = false;
    current.on('open', () => current.send(JSON.stringify(session.hello())));
    current.on('message', bytes => {
      const decoded = JSON.parse(bytes.toString()); if (decoded.schemaVersion === 'aimo/v1') serverEnvelopes.push(assertContract<DeviceEnvelope>('DeviceEnvelope', decoded));
      const work = session.receive(bytes.toString()).then(async () => { if (!recovered && session.epoch) { recovered = true; await engine.recover(() => session.epoch !== null); } }).catch(error => { errors.push(error); });
      pending.add(work); void work.finally(() => pending.delete(work));
    });
    current.on('error', error => errors.push(error)); current.on('close', () => session.close());
    await eventually(() => recovered || errors.length > 0, 'authenticated Connector welcome');
    assert.deepEqual(errors, []);
  };
  const disconnect = () => { device?.close(); socket?.terminate(); };
  let conversation: { conversationId: string };
  try {
    await connect();
    conversation = (await json<{ conversationId: string }>('/api/v1/projects/' + project.projectId + '/conversations', 'POST', { title: 'Fault task', selectedTarget: { kind: 'router_local', deviceId: credentials.deviceId } })).value;
  } catch (error) { disconnect(); await http.close(); journal.close(); rmSync(directory, { recursive: true, force: true }); throw error; }
  const intent = (): RunIntent => ({ clientRequestId: uid(), intent: 'Apply the fixture write once.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [], selectedTarget: { kind: 'router_local', deviceId: credentials.deviceId } });
  const rig = {
    directory, credentials, project, conversation, router, clientEnvelopes, serverEnvelopes, errors, json, intent,
    get service() { return service; }, get pi() { return pi; }, get journal() { return journal; }, get engine() { return engine; }, get device() { return device!; },
    submit: async () => { const accepted = await json<{ runId: string }>('/api/v1/conversations/' + conversation.conversationId + '/runs', 'POST', intent()); assert.equal(accepted.status, 202, JSON.stringify(accepted.value)); return accepted.value.runId; },
    run: (runId: string): Run => service.store.require<{ run: Run }>('run', runId).run,
    executions: () => service.store.all<ExecutionRecord>('execution'),
    setTamper(next?: (text: string) => string | null) { tamper = next; },
    connect, disconnect,
    /** Connector process crash: no drain, pending host calls are abandoned, only the journal survives. */
    async restartConnector() {
      disconnect(); if (router instanceof FaultRouter) router.abandonCallers();
      journal.close(); journal = new Journal(journalPath, credentials.deviceId); engine = openEngine(); await connect();
    },
    /** Cloud process restart on the same volume with a fresh model process. */
    async restartCloud(nextScript: Script = async () => undefined) {
      disconnect(); await http.close();
      pi = new ScriptedPi(nextScript);
      service = new AiMoSessionService({ dataDirectory: join(directory, 'cloud'), publicUrl: logicalOrigin, accounts, piFactory: pi });
      http = new CloudHttp(service, { publicUrl: logicalOrigin }); await http.listen(0); address(); cookie = ''; await login();
      await connect();
    },
    async close() {
      disconnect(); await Promise.allSettled([...pending]);
      await http.close(); journal.close(); rmSync(directory, { recursive: true, force: true });
    },
  };
  return rig;
}
