// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArtifactRef, RunIntent, SessionRunContext, UploadCompleteResponse, UploadRequest } from '@aimo/contracts';
import { ContractValidationError } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { credentialHash } from '../src/auth.js';
import { bytesHash, CloudError, id, now } from '../src/store.js';
import type { PiFactory, PiOpenOptions, PiSession } from '../src/pi.js';

const data = Buffer.from('local document for Cloud admission');
const until = async (check: () => boolean) => { const end = Date.now() + 3000; while (!check()) { if (Date.now() > end) throw new Error('Timed out waiting for model state'); await new Promise(resolve => setTimeout(resolve, 5)); } };
class AttachmentPi implements PiFactory {
  opens = 0; contexts: SessionRunContext[] = []; release?: () => void;
  history() { return []; }
  async open(options: PiOpenOptions): Promise<PiSession> {
    this.opens++;
    const controller = new AbortController();
    writeFileSync(options.transcriptPath, JSON.stringify({ type: 'session', id: id(), version: 3, timestamp: now(), cwd: options.workingDirectory }) + '\n');
    return {
      prompt: async (_text, context) => {
        this.contexts.push(context);
        await new Promise<void>((resolve, reject) => { this.release = resolve; controller.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }); });
        await options.callbacks.complete('Reference analysis complete.', []);
      }, abort: async () => { controller.abort(); }, dispose() {},
    };
  }
}
async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-upload-http-'));
  const pi = new AttachmentPi();
  const options = { dataDirectory: directory, publicUrl: 'http://127.0.0.1:3000', accounts: ['owner', 'other'].map(principalId => ({ principalId, accountName: principalId, displayName: principalId, credentialHash: credentialHash('fixture') })), piFactory: pi };
  let service = new AiMoSessionService({ ...options, initialize: true }), http = new CloudHttp(service, { publicUrl: options.publicUrl }), base = '';
  const listen = async () => { await http.listen(0); const address = http.server.address(); if (!address || typeof address === 'string') throw new Error('Missing HTTP address'); base = 'http://127.0.0.1:' + address.port; };
  await listen();
  const owner = service.auth.login('owner', 'fixture'), other = service.auth.login('other', 'fixture');
  const actor = service.auth.authenticate('aimo_session=' + owner.sessionId, undefined);
  const project = service.createProject(actor, 'Attachments'), conversation = service.createConversation(actor, project.projectId, { title: 'Analysis' });
  http.durable.metadata.insert(conversation.conversationId, { runtime: 'legacy-0.85', frozen: false });
  service.auth.grant('other', project.projectId);
  const call = async (path: string, method = 'GET', body?: unknown, principal = owner) => {
    const response = await fetch(base + path, { method, headers: { Cookie: 'aimo_session=' + principal.sessionId, 'X-CSRF-Token': principal.session.csrfToken, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: response.status === 204 ? undefined : await response.json() as any };
  };
  t.after(async () => { await http.close(); rmSync(directory, { recursive: true, force: true }); });
  const request: UploadRequest = { clientRequestId: 'draft.intent', expectedContentHash: bytesHash(data), name: 'document.txt', mediaType: 'text/plain', kind: 'file', purpose: 'reference', size: data.length, parentRefs: [] };
  const intent = (refs: ArtifactRef[] = [], clientRequestId = id()): RunIntent => ({ clientRequestId, intent: 'Summarize the reference document', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: refs, selectionRefs: [], annotations: [] });
  const create = () => call('/api/v1/projects/' + project.projectId + '/uploads', 'POST', request);
  const put = async (ticket: { uploadId: string; uploadToken: string }, bytes = data) => {
    const response = await fetch(base + '/api/v1/uploads/' + ticket.uploadId + '/content', { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.uploadToken, 'Content-Type': 'application/octet-stream' }, body: bytes });
    return { status: response.status, body: await response.json() as any };
  };
  const complete = (ticket: { uploadId: string }) => call('/api/v1/uploads/' + ticket.uploadId + '/complete', 'POST', { size: data.length, contentHash: bytesHash(data) });
  const runs = '/api/v1/conversations/' + conversation.conversationId + '/runs';
  const submitLegacy = async (_path: string, _method: string, body: RunIntent) => {
    const refused = await call(runs, 'POST', body);
    assert.equal(refused.status, 410); assert.equal(refused.body.code, 'runtime_unsupported');
    try { return { status: 202, body: service.submit(actor, conversation.conversationId, body) as any }; }
    catch (error) {
      if (error instanceof CloudError) return { status: error.status, body: error.error as any };
      if (error instanceof ContractValidationError) return { status: 400, body: { code: 'invalid_contract' } };
      throw error;
    }
  };
  const status = '/api/v1/projects/' + project.projectId + '/upload-intents/' + request.clientRequestId;
  return {
    get service() { return service; }, get base() { return base; }, actor, owner, other, project, conversation, pi, intent, request, runs, status, call, submitLegacy, create, put, complete,
    async reopen() { await http.close(); service = new AiMoSessionService(options); http = new CloudHttp(service, { publicUrl: options.publicUrl }); await listen(); },
    async upload(): Promise<UploadCompleteResponse> { const ticket = await create(); assert.equal(ticket.status, 201); assert.equal((await put(ticket.body)).status, 200); const done = await complete(ticket.body); assert.equal(done.status, 200); return done.body; },
  };
}

test('published upload-intent recovery is authenticated, scoped and additive for old clients', async t => {
  const f = await fixture(t), first = await f.create(); assert.equal(first.status, 201);
  assert.equal((await f.call(f.status)).body.state, 'pending');
  assert.equal((await f.call(f.status, 'GET', undefined, f.other)).status, 404);
  const duplicate = await f.create(); assert.deepEqual(duplicate.body, first.body);
  assert.equal((await f.put(first.body)).status, 200);
  assert.equal((await f.call(f.status)).body.state, 'received');
  const done = await f.complete(first.body); assert.equal(done.status, 200);
  assert.deepEqual((await f.call(f.status)).body.completed, done.body);
  await f.reopen();
  assert.deepEqual((await f.call(f.status)).body.completed, done.body);
  assert.deepEqual((await f.complete(first.body)).body, done.body);
  const { clientRequestId: _intent, expectedContentHash: _hash, ...legacy } = f.request;
  const old = await f.call('/api/v1/projects/' + f.project.projectId + '/uploads', 'POST', legacy);
  assert.equal(old.status, 201); assert.notEqual(old.body.uploadId, first.body.uploadId);
  assert.equal(f.service.store.all('artifact').length, 1);
  assert.equal((await f.call('/api/v1/projects/' + f.project.projectId + '/uploads', 'POST', { ...f.request, expectedContentHash: 'md5:wrong' })).status, 400);
});

test('uncommitted uploads, missing bytes and browser-local refs cannot start Pi work', async t => {
  const f = await fixture(t), ticket = (await f.create()).body;
  const submitted = () => f.submitLegacy(f.runs, 'POST', f.intent([{ artifactId: ticket.uploadId, version: 1 }]));
  assert.equal((await submitted()).status, 404);
  assert.equal((await f.put(ticket)).status, 200);
  assert.equal((await submitted()).status, 404);
  assert.equal((await f.submitLegacy(f.runs, 'POST', { ...f.intent(), inputArtifactRefs: [{ draftId: 'draft.one', revision: 1 }] })).status, 400);
  assert.equal((await f.submitLegacy(f.runs, 'POST', f.intent([{ artifactId: 'local.draft.one', version: 1 }]))).status, 404);
  assert.equal((await f.submitLegacy(f.runs, 'POST', { ...f.intent(), localDraftRefs: [{ draftId: 'draft.one' }] })).status, 400);
  assert.throws(() => f.service.submit(f.actor, f.conversation.conversationId, { ...f.intent(), localDraftRefs: [] } as RunIntent), error => error instanceof ContractValidationError);
  const done = (await f.complete(ticket)).body as UploadCompleteResponse;
  f.service.store.put('artifact', done.artifact.artifactId + ':1', { ...done.artifact, availability: 'uploading' });
  const unavailable = await submitted(); assert.equal(unavailable.status, 409); assert.equal(unavailable.body.code, 'artifact_unavailable');
  f.service.store.put('artifact', done.artifact.artifactId + ':1', done.artifact);
  unlinkSync(f.service.artifacts.path(done.artifactRef));
  const missing = await submitted(); assert.equal(missing.status, 503); assert.equal(missing.body.code, 'artifact_missing');
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(f.pi.opens, 0); assert.equal(f.service.store.all('run').length, 0);
});

test('two tabs and a lost acceptance response reconcile one task with exact verified inputs', async t => {
  const f = await fixture(t), done = await f.upload(), intent = f.intent(structuredClone([done.artifactRef]), 'preparation.one');
  const [first, second] = await Promise.all([f.submitLegacy(f.runs, 'POST', intent), f.submitLegacy(f.runs, 'POST', structuredClone(intent))]);
  assert.equal(first.status, 202); assert.equal(second.status, 202); assert.equal(second.body.runId, first.body.runId);
  await until(() => f.pi.contexts.length === 1);
  assert.equal(f.pi.opens, 1); assert.equal(f.service.store.all('run').length, 1);
  assert.deepEqual(f.pi.contexts[0]!.authorizedArtifactRefs, [done.artifactRef]);
  intent.inputArtifactRefs[0]!.version = 999; // Later browser edits cannot rewrite accepted immutable inputs.
  assert.deepEqual(f.service.store.require<any>('run', first.body.runId).run.frozenInputRefs, [done.artifactRef]);
  const lostResponse = await f.submitLegacy(f.runs, 'POST', f.intent([done.artifactRef], 'preparation.one'));
  assert.equal(lostResponse.status, 202); assert.equal(lostResponse.body.runId, first.body.runId);
  assert.equal((await f.submitLegacy(f.runs, 'POST', { ...f.intent([done.artifactRef], 'preparation.one'), intent: 'Different task' })).body.code, 'request_conflict');
  await f.reopen();
  const recovered = await f.submitLegacy(f.runs, 'POST', f.intent([done.artifactRef], 'preparation.one'));
  assert.equal(recovered.status, 202); assert.equal(recovered.body.runId, first.body.runId);
  assert.equal(f.service.store.all('run').length, 1);
  assert.deepEqual(f.service.store.require<any>('run', first.body.runId).run.frozenInputRefs, [done.artifactRef]);
});

test('accepted inputs and execution continue after the browser event subscription closes', async t => {
  const f = await fixture(t), done = await f.upload(), accepted = await f.submitLegacy(f.runs, 'POST', f.intent([done.artifactRef]));
  assert.equal(accepted.status, 202); await until(() => f.pi.contexts.length === 1);
  const controller = new AbortController();
  const events = await fetch(f.base + '/api/v1/conversations/' + f.conversation.conversationId + '/events?after=0', { headers: { Cookie: 'aimo_session=' + f.owner.sessionId }, signal: controller.signal });
  assert.equal(events.status, 200); controller.abort();
  const stored = f.service.store.require<any>('run', accepted.body.runId);
  assert.deepEqual(stored.run.frozenInputRefs, [done.artifactRef]);
  assert.deepEqual(f.service.artifacts.get(done.artifactRef).contentHash, bytesHash(data));
  f.pi.release!();
  await until(() => f.service.store.require<any>('run', accepted.body.runId).run.phase === 'terminal');
  assert.equal(f.service.store.require<any>('run', accepted.body.runId).run.outcome, 'succeeded');
});
