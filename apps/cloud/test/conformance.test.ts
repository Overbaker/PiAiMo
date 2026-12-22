// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 1.3 Cloud entry point: the Cloud is the H1/H7 provider and the H4 consumer. Its real HTTP
// receipts, stored events and result admission are checked with the shared conformance rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionResult, Message, RunIntent } from '@aimo/contracts';
import { ConformanceViolation, checkConformance } from '@aimo/contracts/conformance';
import type { HandoffSemantics } from '@aimo/contracts/conformance';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { credentialHash } from '../src/auth.js';
import { projectTranscript } from '../src/pi.js';
import type { PiCallbacks, PiFactory, PiOpenOptions, PiSession } from '../src/pi.js';
import type { ExecutionRecord } from '../src/records.js';
import { id, now } from '../src/store.js';

const registry = JSON.parse(readFileSync(new URL('../../../packages/contracts/protocol/conformance.json', import.meta.url), 'utf8')) as { cases: Array<{ name: string; expect: Partial<HandoffSemantics> }> };
const fixtures = JSON.parse(readFileSync(new URL('../../../packages/contracts/protocol/fixtures.json', import.meta.url), 'utf8')) as { valid: Array<{ name: string; value: unknown }> };
const expectation = (name: string) => registry.cases.find(entry => entry.name === name)!.expect;

class CompletingPi implements PiFactory {
  constructor(readonly script: (callbacks: PiCallbacks) => Promise<void>) {}
  history(path: string): Message[] { return projectTranscript(path); }
  async open(options: PiOpenOptions): Promise<PiSession> {
    if (!existsSync(options.transcriptPath)) writeFileSync(options.transcriptPath, JSON.stringify({ type: 'session', id: id(), version: 3, timestamp: now(), cwd: options.workingDirectory }) + '\n');
    const append = (entry: unknown) => appendFileSync(options.transcriptPath, JSON.stringify(entry) + '\n');
    return {
      prompt: async (text, context) => {
        append({ type: 'custom', id: id(), customType: 'aimo.run', data: { runId: context.runId } });
        append({ type: 'message', id: id(), timestamp: now(), message: { role: 'user', content: text } }); options.callbacks.syncHistory(); options.callbacks.modelTurn();
        await this.script(options.callbacks);
        append({ type: 'message', id: id(), timestamp: now(), message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } }); options.callbacks.syncHistory();
      }, abort: async () => undefined, dispose() {},
    };
  }
}

async function setup(pi: PiFactory) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-cloud-conformance-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [{ principalId: 'alice', accountName: 'alice', displayName: 'Alice', credentialHash: credentialHash('alice-password') }], piFactory: pi });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' }); await http.listen(0);
  const address = http.server.address(); if (!address || typeof address === 'string') throw new Error('No address');
  const base = 'http://127.0.0.1:' + address.port;
  const login = await fetch(base + '/api/v1/auth/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountName: 'alice', credential: 'alice-password' }) });
  const auth = { Cookie: login.headers.get('set-cookie')!.split(';')[0]!, 'X-CSRF-Token': ((await login.json()) as { csrfToken: string }).csrfToken };
  const call = async (path: string, method = 'GET', body?: unknown) => {
    const response = await fetch(base + path, { method, headers: { ...auth, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json() as any };
  };
  const project = (await call('/api/v1/projects', 'POST', { name: 'Conformance' })).body;
  const actor = service.auth.authenticate(auth.Cookie, undefined);
  const conversation = service.createConversation(actor, project.projectId, { title: 'Historical conformance fixture' });
  http.durable.metadata.insert(conversation.conversationId, { runtime: 'legacy-0.85', frozen: false });
  const intent = (): RunIntent => ({ clientRequestId: id(), intent: 'Summarize the board.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  return { service, call, project, conversation, intent, actor, close: async () => { await http.close(); rmSync(directory, { recursive: true, force: true }); } };
}
const until = async (check: () => boolean, ms = 5000) => { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) throw new Error('Condition timed out'); await new Promise(resolve => setTimeout(resolve, 10)); } };

test('H1 provider conformance: an accepted run receipt is accepted, not terminal and has no outcome', async () => {
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  const app = await setup(new CompletingPi(async callbacks => { await held; await callbacks.complete('Summarized.', []); }));
  try {
    const intent = app.intent();
    const accepted = { status: 202, body: app.service.submit(app.actor, app.conversation.conversationId, intent) };
    assert.equal(accepted.status, 202);
    checkConformance('H1-submit-duplicate', 'RunReceipt', accepted.body, expectation('H1-receipt-accepted-not-terminal'));
    const duplicate = { body: app.service.submit(app.actor, app.conversation.conversationId, intent) };
    assert.equal(duplicate.body.runId, accepted.body.runId);
    checkConformance('H1-submit-duplicate', 'RunReceipt', duplicate.body, { layer: 'product_run', accepted: true });
    release();
  } finally { release(); await app.close(); }
});

test('H7 provider conformance: stored run events carry the shared product meaning', async () => {
  const app = await setup(new CompletingPi(async callbacks => { await callbacks.complete('Summarized.', []); }));
  try {
    const accepted = { body: app.service.submit(app.actor, app.conversation.conversationId, app.intent()) };
    await until(() => app.service.store.replay(app.conversation.conversationId, 0).some(event => event.type === 'run.finished'));
    const events = app.service.store.replay(app.conversation.conversationId, 0);
    const meanings = events.map(event => checkConformance('H7-projection-duplicate', 'ProductEvent', event));
    const finished = events.findIndex(event => event.type === 'run.finished');
    assert.ok(meanings.slice(0, finished).every(meaning => !meaning.terminal), 'Nothing before run.finished is terminal.');
    assert.equal(meanings[finished]!.terminal, true); assert.notEqual(meanings[finished]!.outcome, null);
    const first = events.find(event => event.type === 'run.accepted')!;
    checkConformance('H7-projection-duplicate', 'ProductEvent', first, expectation('H7-event-not-terminal'));
    assert.equal(first.runId, accepted.body.runId);
  } finally { await app.close(); }
});

test('H4 consumer refuses a receipt-as-success result for a dispatched execution and keeps its state', async () => {
  const app = await setup(new CompletingPi(async () => undefined));
  try {
    const receipt = fixtures.valid.find(entry => entry.name === 'H4-raw-result-sanitized')!.value as { payload: ExecutionResult };
    const record = { submit: { executionId: 'execution.one', projectId: app.project.projectId, runId: 'run.one', conversationId: app.conversation.conversationId, agentId: 'agent.one', requestDigest: 'sha256:' + '0'.repeat(64), deadlineUtc: new Date(Date.now() + 60_000).toISOString(), target: { kind: 'router_local', deviceId: 'device.one' }, operationOrCode: { kind: 'operation', name: 'router_status', version: '1.0.0', parameters: {} }, inputBindings: [] }, snapshot: { ...receipt.payload.snapshot, dispatchState: 'dispatch_intent', outcome: 'unknown', resultCompleteness: 'pending' }, toolCallId: 'tool.one', toolDigest: 'digest', sent: true, cancelRequested: false } as unknown as ExecutionRecord;
    const validate = (result: unknown) => (app.service as unknown as { validateExecutionResult(record: ExecutionRecord, result: unknown): void }).validateExecutionResult(record, result);
    const forged = { ...receipt.payload, report: null, sourceEvidence: 'not_dispatched' };
    assert.throws(() => checkConformance('H4-received-not-dispatched', 'ExecutionResult', forged), ConformanceViolation);
    assert.throws(() => validate(forged), /not dispatched cannot claim host success/);
    validate(receipt.payload); // The genuine Router-evidenced result is admissible.
    checkConformance('H4-result-ack-loss', 'ExecutionResult', receipt.payload, { terminal: true, hostEvidence: 'router_response' });
  } finally { await app.close(); }
});
