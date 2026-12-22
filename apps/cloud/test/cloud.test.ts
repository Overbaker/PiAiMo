// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, appendFileSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { WebSocket } from 'ws';
import { assertContract, canonicalJson, executionDigest } from '@aimo/contracts';
import type { ConnectorWelcome, DeviceEnvelope, ExecutionResult, Message, RunIntent, SessionRunContext } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { credentialHash } from '../src/auth.js';
import { EmbeddedPi, loadBundle, projectTranscript } from '../src/pi.js';
import type { PiCallbacks, PiFactory, PiOpenOptions, PiSession } from '../src/pi.js';
import { bytesHash, id, now, Store, CloudError } from '../src/store.js';

const until = async (check: () => unknown, ms = 3000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('Condition timed out'); await new Promise(r => setTimeout(r, 10)); } };
class FakePi implements PiFactory {
  opens = 0; prompts: string[] = [];
  constructor(readonly script: (callbacks: PiCallbacks, signal: AbortSignal, context: SessionRunContext) => Promise<void>) {}
  history(path: string): Message[] { return projectTranscript(path); }
  async open(options: PiOpenOptions): Promise<PiSession> {
    this.opens++; const controller = new AbortController();
    if (!existsSync(options.transcriptPath)) writeFileSync(options.transcriptPath, JSON.stringify({ type: 'session', id: id(), version: 3, timestamp: now(), cwd: options.workingDirectory }) + '\n');
    const append = (entry: unknown) => appendFileSync(options.transcriptPath, JSON.stringify(entry) + '\n');
    return {
      prompt: async (text, context) => {
        this.prompts.push(text); append({ type: 'custom', id: id(), customType: 'aimo.run', data: { runId: context.runId } });
        append({ type: 'message', id: id(), timestamp: now(), message: { role: 'user', content: text } }); options.callbacks.syncHistory(); options.callbacks.modelTurn();
        await this.script(options.callbacks, controller.signal, context);
        append({ type: 'message', id: id(), timestamp: now(), message: { role: 'assistant', content: [{ type: 'text', text: 'Verified.' }] } }); options.callbacks.syncHistory();
      }, abort: async () => { controller.abort(); }, dispose() {},
    };
  }
}
const hold = (_callbacks: PiCallbacks, signal: AbortSignal): Promise<void> => new Promise((_, reject) => { const abort = () => reject(new Error('aborted')); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort(); });
async function setup(pi = new FakePi(hold), extra: Partial<ConstructorParameters<typeof AiMoSessionService>[0]> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-cloud-test-'));
  const accounts = [{ principalId: 'alice', accountName: 'alice', displayName: 'Alice', credentialHash: credentialHash('alice-password') }, { principalId: 'bob', accountName: 'bob', displayName: 'Bob', credentialHash: credentialHash('bob-password') }];
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts, piFactory: pi, ...extra });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' }); await http.listen(0);
  const address = http.server.address(); if (!address || typeof address === 'string') throw new Error('No address'); const base = 'http://127.0.0.1:' + address.port;
  const login = async (name = 'alice') => { const response = await fetch(base + '/api/v1/auth/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountName: name, credential: name + '-password' }) }); assert.equal(response.status, 200); const session = await response.json() as { csrfToken: string }; return { cookie: response.headers.get('set-cookie')!.split(';')[0]!, csrf: session.csrfToken }; };
  const call = async (path: string, method = 'GET', body?: unknown, auth?: { cookie: string; csrf: string }) => {
    const response = await fetch(base + path, { method, headers: { ...(auth ? { Cookie: auth.cookie, 'X-CSRF-Token': auth.csrf } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: response.status === 204 ? undefined : await response.json() as any, response };
  };
  const auth = await login(); const project = (await call('/api/v1/projects', 'POST', { name: 'Design' }, auth)).body;
  const actor = service.auth.authenticate(auth.cookie, undefined);
  const conversation = service.createConversation(actor, project.projectId, { title: 'Historical legacy fixture' });
  http.durable.metadata.insert(conversation.conversationId, { runtime: 'legacy-0.85', frozen: false });
  const legacyCall = async (path: string, method = 'GET', body?: any, auth?: { cookie: string; csrf: string }) => {
    if (method !== 'POST') return call(path, method, body, auth);
    const conversationRun = /^\/api\/v1\/conversations\/([^/]+)\/runs$/.exec(path);
    const runAction = /^\/api\/v1\/runs\/([^/]+)\/(cancel|inputs|resume)$/.exec(path);
    if (!conversationRun && !runAction) return call(path, method, body, auth);
    try {
      const actor = service.auth.authenticate(auth?.cookie, undefined);
      const result = conversationRun ? service.submit(actor, conversationRun[1]!, body)
        : runAction![2] === 'cancel' ? service.cancel(actor, runAction![1]!, body.clientRequestId)
        : runAction![2] === 'inputs' ? service.answer(actor, runAction![1]!, body) : service.resume(actor, runAction![1]!, body);
      return { status: 202, body: result, response: undefined };
    } catch (error) { if (error instanceof CloudError) return { status: error.status, body: error.error, response: undefined }; throw error; }
  };
  const intent = (requestId = id()): RunIntent => ({ clientRequestId: requestId, intent: 'Describe current document.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  return { service, http, directory, base, login, call, legacyCall, auth, project, conversation, intent, pi, accounts, close: async () => { await http.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test('H1 auth, CSRF, cross-project and strict JSON boundaries', async () => {
  const app = await setup();
  try {
    assert.equal((await app.call('/api/v1/projects')).status, 401);
    const bob = await app.login('bob'); assert.equal((await app.call('/api/v1/projects', 'GET', undefined, bob)).body.projects.length, 0);
    assert.equal((await app.call('/api/v1/conversations/' + app.conversation.conversationId, 'GET', undefined, bob)).status, 403);
    const csrf = await fetch(app.base + '/api/v1/projects', { method: 'POST', headers: { Cookie: app.auth.cookie, 'Content-Type': 'application/json' }, body: '{"name":"Invalid"}' }); assert.equal(csrf.status, 403);
    const duplicate = await fetch(app.base + '/api/v1/projects', { method: 'POST', headers: { Cookie: app.auth.cookie, 'X-CSRF-Token': app.auth.csrf, 'Content-Type': 'application/json' }, body: '{"name":"A","name":"B"}' }); assert.equal(duplicate.status, 400);
    const malformed = await fetch(app.base + '/api/v1/projects', { method: 'POST', headers: { Cookie: app.auth.cookie, 'X-CSRF-Token': app.auth.csrf, 'Content-Type': 'application/json' }, body: Buffer.from([123,34,110,97,109,101,34,58,34,0xff,34,125]) }); assert.equal(malformed.status, 400);
  } finally { await app.close(); }
});

test('H1 duplicate outranks busy and later board revisions; cancellation persists before model stops', async () => {
  const app = await setup();
  try {
    const intent = app.intent(); const first = await app.legacyCall('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', intent, app.auth); assert.equal(first.status, 202);
    await until(() => app.pi.opens === 1);
    await app.legacyCall('/api/v1/boards/' + app.project.defaultBoardId, 'PATCH', { expectedRevision: 0, operations: [{ kind: 'rename', name: 'Changed' }] }, app.auth);
    const duplicate = await app.legacyCall('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', intent, app.auth); assert.equal(duplicate.body.runId, first.body.runId);
    assert.equal((await app.legacyCall('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', app.intent(), app.auth)).body.code, 'conversation_busy');
    assert.equal((await app.legacyCall('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', { ...intent, intent: 'different' }, app.auth)).body.code, 'request_conflict');
    await app.legacyCall('/api/v1/runs/' + first.body.runId + '/cancel', 'POST', { clientRequestId: id() }, app.auth);
    await until(() => app.service.getRun({ kind: 'user', principalId: 'alice', sessionId: '', csrfToken: '' }, first.body.runId).run.phase === 'terminal');
    const run = (await app.legacyCall('/api/v1/runs/' + first.body.runId, 'GET', undefined, app.auth)).body; assert.equal(run.outcome, 'cancelled'); assert.equal(run.cancelSummary.modelStopped, true); assert.equal(app.pi.prompts.length, 1);
  } finally { await app.close(); }
});

test('H2 loop outlives browser subscription and requires explicit verified completion', async () => {
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const pi = new FakePi(async callbacks => { await gate; await callbacks.complete('Reference analysis complete.', []); }); const app = await setup(pi);
  try {
    const receipt = (await app.legacyCall('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', app.intent(), app.auth)).body;
    await until(() => pi.prompts.length === 1);
    const controller = new AbortController(); const events = await fetch(app.base + '/api/v1/conversations/' + app.conversation.conversationId + '/events?after=0', { headers: { Cookie: app.auth.cookie }, signal: controller.signal }); assert.equal(events.status, 200); controller.abort();
    release(); await until(() => app.service.store.require<any>('run', receipt.runId).run.phase === 'terminal');
    const conversation = (await app.legacyCall('/api/v1/conversations/' + app.conversation.conversationId, 'GET', undefined, app.auth)).body;
    assert.equal(conversation.currentRun.outcome, 'succeeded');
    const messages = conversation.messages as Message[];
    const projections = messages.filter(message => ['aimo_delivery', 'aimo_composition'].includes(message.tool?.name ?? ''));
    assert.equal(messages.length - projections.length, 2, 'the original user/assistant transcript is unchanged');
    assert.deepEqual(projections.map(message => message.tool!.name).sort(), ['aimo_composition', 'aimo_delivery']);
    for (const message of projections) {
      assert.equal(message.runId, receipt.runId); assert.equal(message.role, 'tool'); assert.equal(message.tool!.status, 'succeeded');
      assert.equal(message.tool!.toolCallId, message.messageId); assert.deepEqual(message.artifactRefs, []);
    }
    const delivery = projections.find(message => message.tool!.name === 'aimo_delivery')!;
    assert.equal(delivery.messageId, `delivery:${receipt.runId}`); assert.equal(delivery.text, 'Reference analysis complete.');
    const composition = projections.find(message => message.tool!.name === 'aimo_composition')!;
    assert.equal(composition.messageId, `composition:${receipt.runId}`);
    assert.deepEqual(JSON.parse(composition.text), { primary: [], supporting: [], notes: [], compare: [] });
    const eventsBefore = app.service.store.cursor(app.conversation.conversationId); await app.legacyCall('/api/v1/conversations/' + app.conversation.conversationId, 'GET', undefined, app.auth); assert.equal(app.service.store.cursor(app.conversation.conversationId), eventsBefore);
  } finally { release(); await app.close(); }
  const unverified = await setup(new FakePi(async () => {}));
  try { const result = (await unverified.legacyCall('/api/v1/conversations/' + unverified.conversation.conversationId + '/runs', 'POST', unverified.intent(), unverified.auth)).body; await until(() => unverified.service.store.require<any>('run', result.runId).run.phase === 'terminal'); assert.equal(unverified.service.store.require<any>('run', result.runId).run.outcome, 'failed'); } finally { await unverified.close(); }
});

test('H1 versioned input resumes original run and duplicate answer is idempotent', async () => {
  const pi = new FakePi(async (callbacks, signal) => { await callbacks.requestInput([{ questionId: 'purpose', kind: 'text', prompt: 'Purpose?', required: true }], signal); await callbacks.complete('Answered.', []); });
  const app = await setup(pi);
  try {
    const receipt = (await app.legacyCall('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', app.intent(), app.auth)).body;
    await until(() => app.service.store.require<any>('run', receipt.runId).run.phase === 'waiting_input');
    const run = (await app.legacyCall('/api/v1/runs/' + receipt.runId, 'GET', undefined, app.auth)).body;
    const answer = { inputRequestId: run.inputRequest.inputRequestId, inputRevision: 0, answers: [{ questionId: 'purpose', kind: 'text', text: 'Museum' }], clientRequestId: id() };
    assert.equal((await app.legacyCall('/api/v1/runs/' + receipt.runId + '/inputs', 'POST', { ...answer, inputRevision: 1 }, app.auth)).status, 409);
    assert.equal((await app.legacyCall('/api/v1/runs/' + receipt.runId + '/inputs', 'POST', answer, app.auth)).body.runId, receipt.runId);
    assert.equal((await app.legacyCall('/api/v1/runs/' + receipt.runId + '/inputs', 'POST', answer, app.auth)).body.runId, receipt.runId);
    await until(() => app.service.store.require<any>('run', receipt.runId).run.phase === 'terminal'); assert.equal(pi.opens, 1);
  } finally { await app.close(); }
});

test('H6 staged upload hash validation, download authorization and immutable completion', async () => {
  const app = await setup();
  try {
    const bytes = Buffer.from('real artifact bytes'); const hash = bytesHash(bytes);
    const ticket = (await app.call('/api/v1/projects/' + app.project.projectId + '/uploads', 'POST', { name: 'notes.txt', mediaType: 'text/plain', size: bytes.length, purpose: 'reference', kind: 'file', parentRefs: [] }, app.auth)).body;
    assert.equal((await fetch(new URL(ticket.uploadUrl, app.base), { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.uploadToken }, body: bytes })).status, 200);
    assert.equal((await app.call('/api/v1/uploads/' + ticket.uploadId + '/complete', 'POST', { size: bytes.length, contentHash: 'sha256:' + '0'.repeat(64) }, app.auth)).status, 422);
    const complete = (await app.call('/api/v1/uploads/' + ticket.uploadId + '/complete', 'POST', { size: bytes.length, contentHash: hash }, app.auth)).body;
    assert.equal(complete.artifact.availability, 'available');
    assert.deepEqual((await app.call('/api/v1/uploads/' + ticket.uploadId + '/complete', 'POST', { size: bytes.length, contentHash: hash }, app.auth)).body.artifactRef, complete.artifactRef);
    const bob = await app.login('bob'); assert.equal((await app.call('/api/v1/artifacts/' + complete.artifactRef.artifactId + '?version=1', 'GET', undefined, bob)).status, 403);
    const download = (await app.call('/api/v1/artifacts/' + complete.artifactRef.artifactId + '/download-ticket', 'POST', { version: 1, purpose: 'download' }, app.auth)).body;
    assert.equal(await (await fetch(new URL(download.downloadUrl, app.base))).text(), bytes.toString());
  } finally { await app.close(); }
});

test('H7 restart never prompts automatically, stable transcript projection and explicit resume', async () => {
  const app = await setup(); let restarted: AiMoSessionService | undefined;
  try {
    const receipt = (await app.legacyCall('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', app.intent(), app.auth)).body;
    await until(() => app.pi.prompts.length === 1); const messages = app.service.conversation({ kind: 'user', principalId: 'alice', sessionId: '', csrfToken: '' }, app.conversation.conversationId).messages;
    await app.http.close();
    const pi = new FakePi(async callbacks => callbacks.complete('Recovered.', []));
    restarted = new AiMoSessionService({ dataDirectory: app.directory, accounts: app.accounts, publicUrl: app.base, piFactory: pi });
    const actor = { kind: 'user' as const, principalId: 'alice', sessionId: '', csrfToken: '' };
    const snapshot = restarted.conversation(actor, app.conversation.conversationId); assert.equal(snapshot.currentRun?.phase, 'interrupted'); assert.deepEqual(snapshot.messages, messages); assert.equal(pi.opens, 0);
    const request = { resumeRequestId: id(), expectedRunRevision: snapshot.currentRun!.revision };
    restarted.resume(actor, receipt.runId, request); await until(() => restarted!.getRun(actor, receipt.runId).run.phase === 'terminal'); assert.equal(pi.opens, 1); assert.equal(pi.prompts.filter(p => p === app.intent().intent).length, 0);
  } finally { if (restarted) await restarted.close(); else await app.http.close(); rmSync(app.directory, { recursive: true, force: true }); }
});

test('H7 expired event cursor returns schema-valid resync snapshot; storage ownership and missing volume fail closed', async () => {
  const app = await setup(undefined, { retainedEvents: 2 });
  try {
    assert.throws(() => new Store(app.directory), /owns/);
    await app.legacyCall('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', app.intent(), app.auth); await until(() => app.pi.prompts.length === 1);
    const response = await app.legacyCall('/api/v1/conversations/' + app.conversation.conversationId + '/events?after=0', 'GET', undefined, app.auth); assert.equal(response.status, 409); assertContract('ResyncRequired', response.body);
  } finally { await app.close(); }
  const path = mkdtempSync(join(tmpdir(), 'aimo-cloud-missing-')); writeFileSync(join(path, 'initialized'), 'aimo-cloud/v1'); assert.throws(() => new Store(path, true), /missing/); rmSync(path, { recursive: true });
});

test('H4 actual WebSocket handshake, device discovery and result ACK keep execution facts independent from cancellation', async () => {
  const pi = new FakePi(async (callbacks, signal) => { const result = await callbacks.execute('stable-tool-1', { kind: 'operation', name: 'Archive.List', version: '1.0.0', parameters: {} }, [], signal); await callbacks.complete('Archive checked.', []); });
  const app = await setup(pi); let socket: WebSocket | undefined; let submit: Extract<DeviceEnvelope, { kind: 'execution.submit' }> | undefined; let epoch = ''; let ack = 0; let cancels = 0; let deviceId = '';
  try {
    const pairing = (await app.legacyCall('/api/v1/device-pairings', 'POST', { displayName: 'Test device' }, app.auth)).body;
    const pairingResponse = await app.legacyCall('/connector/v1/pair', 'POST', { pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, deviceIdentity: 'test-machine', connectorVersion: '0.1.0', connectorInstanceId: id() }); assert.equal(pairingResponse.status, 201, JSON.stringify(pairingResponse.body)); const credential = pairingResponse.body; deviceId = credential.deviceId;
    socket = new WebSocket(app.base.replace('http:', 'ws:') + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credential.deviceCredential } });
    const send = (kind: DeviceEnvelope['kind'], payload: unknown, commandId = id()) => socket!.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', kind, commandId, connectionEpoch: epoch, sentAt: now(), payload })));
    socket.on('message', data => {
      const message = JSON.parse(data.toString());
      if (message.kind === 'welcome') { epoch = message.connectionEpoch; return; }
      const envelope = assertContract<DeviceEnvelope>('DeviceEnvelope', message);
      if (envelope.kind === 'discovery.request') send('discovery.result', { targets: { deviceId, observedAt: now(), completeness: 'complete', targets: [] }, capabilities: { deviceId, catalogHash: bytesHash(Buffer.from('catalog')), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'NotAdvertised', operations: [{ name: 'Archive.List', version: '1.0.0', source: 'router', targetKind: 'Any', scope: 'Host', parameterSchema: { type: 'object', additionalProperties: false }, fileParameterPointers: [], description: 'Read archive.' }], codeLanes: [], supportsHostContinuation: false } }, envelope.commandId);
      if (envelope.kind === 'execution.submit') { submit = envelope; send('execution.received', { executionId: envelope.payload.executionId, requestDigest: envelope.payload.requestDigest, revision: 1, receivedAt: now(), dispatchState: 'dispatch_intent' }, envelope.commandId); }
      if (envelope.kind === 'execution.cancel') { cancels++; send('execution.cancelAck', { executionId: envelope.payload.executionId, cancelState: 'acknowledged', disposition: 'accepted', revision: 2 }, envelope.commandId); }
      if (envelope.kind === 'result.stored') ack++;
    });
    await new Promise<void>((resolve, reject) => { socket!.once('open', resolve); socket!.once('error', reject); });
    socket.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId, connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })); await until(() => epoch);
    const receipt = (await app.legacyCall('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', { ...app.intent(), selectedTarget: { kind: 'router_local', deviceId } }, app.auth)).body;
    await until(() => submit);
    const pendingResult = await app.legacyCall('/api/v1/executions/' + submit!.payload.executionId, 'GET', undefined, app.auth);
    assert.equal(pendingResult.status, 200); assertContract('ExecutionResult', pendingResult.body); assert.equal(pendingResult.body.report, null); assert.equal(pendingResult.body.sourceEvidence, 'unresolved');
    const bob = await app.login('bob'); assert.equal((await app.legacyCall('/api/v1/executions/' + submit!.payload.executionId, 'GET', undefined, bob)).status, 403);
    assert.equal(submit!.payload.projectId, app.project.projectId); assert.equal(submit!.payload.conversationId, app.conversation.conversationId);
    await app.legacyCall('/api/v1/runs/' + receipt.runId + '/cancel', 'POST', { clientRequestId: id() }, app.auth); await until(() => cancels === 1);
    assert.equal(app.service.store.require<any>('run', receipt.runId).run.phase, 'cancelling');
    const result: ExecutionResult = { sourceEvidence: 'router_response', snapshot: { executionId: submit!.payload.executionId, routerRunId: id(), revision: 3, dispatchState: 'terminal', cancelState: 'acknowledged', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'unknown', observedAt: now() }, artifactRefs: [] }, report: { success: true, status: 'succeeded', code: '', summary: 'Archive listed.', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [] } };
    send('execution.result', result); await until(() => ack === 1);
    const run = app.service.store.require<any>('run', receipt.runId).run; assert.equal(run.outcome, 'cancelled'); assert.equal(run.executionSummaries[0].outcome, 'succeeded');
    const publicResult = await app.legacyCall('/api/v1/executions/' + submit!.payload.executionId, 'GET', undefined, app.auth); assert.equal(publicResult.body.report.summary, 'Archive listed.'); assert.equal(publicResult.body.sourceEvidence, 'router_response'); assert.equal('submit' in publicResult.body, false);
    send('execution.result', result); await until(() => ack === 2); assert.equal(app.service.store.all('execution').length, 1);
  } finally { socket?.terminate(); await app.close(); }
});

test('H2 real Pi 1.3 SDK constructs with explicit resources and no model network calls', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-real-pi-')); const store = new Store(directory, true);
  let session: PiSession | undefined;
  try {
    const callbacks: PiCallbacks = { discover: async () => ({}), execute: async () => ({}), requestInput: async () => ([]), createCode: async () => ({ artifactId: id(), version: 1 }), complete: async () => {}, delta() {}, syncHistory() {}, modelTurn() {} };
    session = await new EmbeddedPi({}).open({ transcriptPath: join(directory, 'transcripts', 'real.jsonl'), workingDirectory: directory, bundle: loadBundle(), callbacks });
    const header = JSON.parse(readFileSync(join(directory, 'transcripts', 'real.jsonl'), 'utf8').split('\n')[0]!); assert.equal(header.type, 'session'); assert.equal(header.version, 3);
    assert.equal(new EmbeddedPi({}).history(join(directory, 'transcripts', 'real.jsonl')).length, 0);
  } finally { session?.dispose(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('H2/H7 real Pi transcript marker keeps streamed and completed message identity through replay', async () => {
  const sdk = await import('@earendil-works/pi-coding-agent');
  const directory = mkdtempSync(join(tmpdir(), 'aimo-pi-projection-')); const path = join(directory, 'conversation.jsonl'); writeFileSync(path, '');
  try {
    const manager = sdk.SessionManager.open(path, directory, directory); const messageId = id(); const timestamp = Date.now(); const runId = id();
    manager.appendCustomEntry('aimo.run', { runId });
    manager.appendCustomEntry('aimo.message', { messageId, timestamp, role: 'assistant' });
    // Crash before assistant persistence: there is a durable identity but no invented completed text.
    assert.equal(projectTranscript(path).length, 0);
    manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'The actual result.' }], timestamp, api: 'openai-responses', provider: 'openai', model: 'fixture', stopReason: 'stop', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } as any);
    const first = projectTranscript(path); const restarted = projectTranscript(path);
    assert.equal(first.length, 1); assert.equal(first[0]!.messageId, messageId); assert.equal(first[0]!.runId, runId); assert.deepEqual(first, restarted);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('H1/H7 close tracking releases only the product task, keeps unknown execution and requires explicit previousRunId', async () => {
  const app = await setup();
  try {
    const actor = { kind: 'user' as const, principalId: 'alice', sessionId: '', csrfToken: '' };
    const receipt = (await app.legacyCall('/api/v1/conversations/' + app.conversation.conversationId + '/runs', 'POST', app.intent(), app.auth)).body;
    await until(() => app.pi.prompts.length === 1); await app.http.close();
    const restored = new AiMoSessionService({ dataDirectory: app.directory, publicUrl: app.base, accounts: app.accounts, piFactory: new FakePi(hold) });
    try {
      const crashed = restored.getRun(actor, receipt.runId);
      const submitBase = { executionId: id(), projectId: app.project.projectId, runId: receipt.runId, conversationId: app.conversation.conversationId, agentId: id(), deadlineUtc: new Date(Date.now() + 60_000).toISOString(), target: { kind: 'router_local' as const, deviceId: 'offline-device' }, operationOrCode: { kind: 'operation' as const, name: 'Archive.List', version: '1.0.0', parameters: {} }, inputBindings: [] };
      const snapshot = { executionId: submitBase.executionId, revision: 1, dispatchState: 'dispatch_intent' as const, cancelState: 'none' as const, outcome: 'unknown' as const, resultCompleteness: 'pending' as const, targetObservation: { state: 'unknown' as const, observedAt: null }, artifactRefs: [] };
      restored.store.put('execution', submitBase.executionId, { submit: { ...submitBase, requestDigest: await executionDigest(submitBase) }, snapshot, toolCallId: 'lost-response-tool', toolDigest: bytesHash(Buffer.from('fixture')), sent: true, cancelRequested: false });
      crashed.run.executionSummaries = [snapshot]; crashed.run.phase = 'recovery_required'; restored.store.put('run', receipt.runId, crashed);
      const before = crashed.run;
      assert.throws(() => restored.closeTracking(actor, receipt.runId, { clientRequestId: id(), expectedRunRevision: before.revision - 1, acknowledgeUnresolved: true, reason: 'Stop product tracking.' }), /revision/);
      const close = { clientRequestId: id(), expectedRunRevision: before.revision, acknowledgeUnresolved: true as const, reason: 'Stop product tracking.' };
      assert.equal(restored.closeTracking(actor, receipt.runId, close).outcome, 'abandoned'); assert.equal(restored.closeTracking(actor, receipt.runId, close).outcome, 'abandoned');
      assert.equal(restored.getExecutionResult(actor, submitBase.executionId).snapshot.outcome, 'unknown'); assert.equal(restored.getExecutionResult(actor, submitBase.executionId).sourceEvidence, 'unresolved');
      assert.throws(() => restored.submit(actor, app.conversation.conversationId, app.intent()), /associate/);
      assert.equal(restored.submit(actor, app.conversation.conversationId, { ...app.intent(), previousRunId: receipt.runId }).phase, 'accepted');
    } finally { await restored.close(); }
  } finally { rmSync(app.directory, { recursive: true, force: true }); }
});

test('H3 production skill publication hashes domain sources and rejects altered content', () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-skill-test-'));
  try {
    const root = resolve(import.meta.dirname, '../../..');
    const publication = join(directory, 'publication');
    execFileSync(process.execPath, [join(root, 'scripts/build-cloud-skills.mjs'), publication], { cwd: root });
    const published = loadBundle(join(publication, 'manifest.json'));
    // E16 adds two recipes to the five published domain names; always verify a fresh isolated build.
    assert.deepEqual(published.manifest.skills.map(skill => skill.name).sort(),
      ['aimo', 'aimo-design', 'aimo-gh-composer', 'aimo-gh-executor', 'aimo-rhino-executor', 'recipe-gh-cluster-refactor', 'recipe-preserve-original']);
    assert.equal(published.manifest.resources?.length, 14);
    const path = join(publication, published.manifest.skills[0]!.relativePath);
    appendFileSync(path, '\nUntrusted modified domain content');
    assert.throws(() => loadBundle(join(publication, 'manifest.json')), /hash/);
    const bundle = loadBundle(); const skill = bundle.manifest.skills[0]!;
    const name = 'core.md'; const manifest = { ...bundle.manifest, skills: [{ ...skill, relativePath: name }] };
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest)); writeFileSync(join(directory, name), 'Untrusted modified content');
    assert.throws(() => loadBundle(join(directory, 'manifest.json')), /hash/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('web capability responses strip executor profiles without changing the observed catalog', async () => {
  const app = await setup();
  try {
    const { catalogPolicyIdentity } = await import('../src/host/catalog-policy.js');
    const ticket = app.service.devices.pairing('alice', 'Profile device');
    const credentials = app.service.devices.pair({ pairingId: ticket.pairingId, pairingCode: ticket.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: 'profile-device' });
    const catalog = { deviceId: credentials.deviceId, catalogHash: 'sha256:' + 'a'.repeat(64), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: [], supportsHostContinuation: false,
      executableProfile: { schemaVersion: 'aimo/capability-profile/v1', targetKind: 'Rhino', host: { product: 'Rhino', productVersion: '8', runtime: 'rhino', runtimeVersion: '8' }, plugins: [], lanes: [], connector: { build: 'build', connectorPolicyVersion: 'v1', transportCapabilities: [] }, router: { protocol: 3, version: '1', features: [] }, policies: catalogPolicyIdentity(), normalizerVersion: 1 } };
    assertContract('CapabilityCatalog', catalog);
    app.service.devices.observed = () => ({ targets: { deviceId: credentials.deviceId, observedAt: now(), completeness: 'complete', targets: [] }, capabilities: catalog }) as ReturnType<typeof app.service.devices.observed>;
    const response = await app.call('/api/v1/devices/' + credentials.deviceId + '/capabilities', 'GET', undefined, app.auth);
    assert.equal(response.status, 200); assert.equal('executableProfile' in response.body, false);
    assertContract('WebCapabilityCatalog', response.body); assert.ok(catalog.executableProfile);
  } finally { await app.close(); }
});
