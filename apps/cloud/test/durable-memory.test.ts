// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import fc from 'fast-check';
import type { HostContext, ExperienceCapturePort } from '@aimo/host-api';
import { createCloudMemoryServices } from '../src/durable/memory-services.js';
import { Store, now, fail } from '../src/store.js';
import { Auth, credentialHash } from '../src/auth.js';
import { Artifacts } from '../src/artifacts.js';
import { ProjectKnowledge } from '../src/knowledge/service.js';
import { ExperienceLibraries } from '../src/experience/libraries.js';
import { SessionHostAuthority } from '../src/host/authorization.js';
import type { RunRecord, ConversationRecord } from '../src/records.js';

const context: HostContext = { tenant: 'project', projectId: 'project', conversationId: 'conversation', principalId: 'owner' };
const actor = (c = context) => ({ kind: 'user' as const, principalId: c.principalId, sessionId: '', csrfToken: '' });
const captureAnswer = { text: JSON.stringify({ entries: [{ key: 'facade-method', kind: 'method', title: 'Facades', summary: 'facade spacing', facts: ['spacing is observed'], general: false, confidence: 0.9 }], reason: 'fixture' }) };
const gate: ExperienceCapturePort = async () => captureAnswer;
function fixture(enabled = true) {
  const directory = mkdtempSync(join(import.meta.dirname, '.memory-'));
  const store = new Store(join(directory, 'cloud'), true);
  const auth = new Auth(store, ['owner', 'foreign'].map(principalId => ({ principalId, accountName: principalId, displayName: principalId, credentialHash: credentialHash('fixture-only') })));
  auth.grant('owner', 'project'); auth.grant('foreign', 'foreign-project');
  store.put('project', 'project', { projectId: 'project', name: 'Project', defaultBoardId: 'board', createdAt: now(), updatedAt: now() });
  store.put('conversation', 'conversation', { principalId: 'owner', summary: { conversationId: 'conversation', projectId: 'project' } });
  const record = { durable: true, projectId: 'project', principalId: 'owner', run: { runId: 'run', conversationId: 'conversation', phase: 'terminal', outcome: 'succeeded',
    frozenInput: { intent: 'facade spacing' }, frozenInputRefs: [], artifactRefs: [], executionSummaries: [], cancelSummary: { requested: false } }, metrics: {} } as unknown as RunRecord;
  store.put('run', 'run', record); store.put('durable_task_run', 'tool-task', 'run'); store.put('durable_active_run', 'conversation', 'run');
  const artifacts = new Artifacts(store, auth, 'http://127.0.0.1', () => {});
  const libraries = new ExperienceLibraries({ store, auth, artifacts }, { enabled, gateSettings: { timeoutMs: 1000, threshold: 0.6 } });
  const authority = new SessionHostAuthority({ store, conversationRecord(user, id) {
    const c = store.require<ConversationRecord & { principalId: string }>('conversation', id);
    if (user.principalId !== c.principalId) fail(403, 'conversation_forbidden', 'auth', 'Conversation principal differs.'); return c;
  } }, auth, actor, projectId => projectId);
  let hits: any[] = []; let afterSearch: (() => void) | undefined;
  const prepared = (text: string) => ({ content: text, metadata: {}, clauses: [], chunks: [{ index: 0, start: 0, end: text.length, content: text }], profile: 'fixture' });
  const knowledge = new ProjectKnowledge(store, auth, artifacts, { python: 'fixture', database: 'fixture', cache: 'fixture', model: 'fixture', revision: 'fixture', dimension: 3, agentIngestProjects: ['project'] }, {
    async request<T>(action: string, payload: any): Promise<T> { if (action === 'prepare') return prepared(payload.content) as T; if (action === 'search') { afterSearch?.(); return { results: hits } as T; } return {} as T; }, close() {},
  });
  const ports = createCloudMemoryServices({ store, authority, actor, knowledge, experience: libraries });
  return { store, auth, artifacts, libraries, knowledge, ports, record,
    hits(value: any[], after?: () => void) { hits = value; afterSearch = after; },
    async close() { await knowledge.close(); await libraries.close(); store.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}
async function indexed(f: ReturnType<typeof fixture>) {
  const ref = f.artifacts.createManaged('project', 'run', 'facade.txt', 'authorized facade source', 'file', 'text/plain');
  const job = f.knowledge.enqueue(actor(), 'project', ref, 'fixture-index');
  const deadline = Date.now() + 2000;
  while (f.knowledge.job(actor(), job.jobId).state !== 'indexed') { assert.ok(Date.now() < deadline); await new Promise(resolve => setTimeout(resolve, 5)); }
  f.hits([{ sourceId: ref.artifactId, generation: job.generation, content: 'authorized facade source', score: 0.9, metadata: { chunk_id: 0 } }]);
  return { ref, job };
}
const call = { taskId: 'tool-task', callId: 'call' };

test('knowledge port excludes revoked access and tombstoned sources even with lingering vector hits', async () => {
  const f = fixture();
  try {
    const { ref } = await indexed(f);
    const found = await f.ports.knowledge!.request(context, call, { action: 'search', query: 'facade' });
    assert.ok(found.ok); assert.equal((found.value as any).results.length, 1);
    await f.knowledge.remove(actor(), 'project', ref.artifactId);
    const empty = await f.ports.knowledge!.request(context, call, { action: 'search', query: 'facade' });
    assert.ok(empty.ok); assert.deepEqual((empty.value as any).results, []);
    assert.equal((await f.ports.knowledge!.request(context, call, { action: 'read', sourceId: ref.artifactId })).ok, false);
    f.store.delete('membership', 'owner:project');
    assert.equal((await f.ports.knowledge!.request(context, call, { action: 'search', query: 'facade' })).ok, false);
  } finally { await f.close(); }
});

test('knowledge rejects revocation during an asynchronous vector query without disclosing its hits', async () => {
  const f = fixture();
  try {
    const { ref, job } = await indexed(f);
    f.hits([{ sourceId: ref.artifactId, generation: job.generation, content: 'secret', score: 1, metadata: { chunk_id: 0 } }], () => f.store.delete('membership', 'owner:project'));
    const result = await f.ports.knowledge!.request(context, call, { action: 'search', query: 'facade' });
    assert.equal(result.ok, false); assert.doesNotMatch(JSON.stringify(result), /secret/);
  } finally { await f.close(); }
});

test('both ports reject forged tenants, principals, conversation ids and task/run bindings', async () => {
  const f = fixture();
  try {
    await fc.assert(fc.asyncProperty(fc.constantFrom('tenant', 'projectId', 'principalId', 'conversationId'), fc.string({ minLength: 1, maxLength: 24 }).filter(value => !Object.values(context).includes(value)), async (key, value) => {
      const forged = { ...context, [key]: value };
      assert.equal((await f.ports.knowledge!.request(forged, call, { action: 'search', query: 'facade' })).ok, false);
      assert.equal((await f.ports.experience!.run(forged, call)).ok, false);
      assert.equal((await f.ports.experience!.capture(forged, 'run', gate)).ok, false);
    }), { seed: 3103, numRuns: 32 });
    assert.equal((await f.ports.knowledge!.request(context, { taskId: 'foreign-task', callId: 'call' }, { action: 'search', query: 'facade' })).ok, false);
    f.store.put('run', 'foreign-run', { ...f.record, principalId: 'foreign' });
    assert.equal((await f.ports.experience!.write(context, 'foreign-run', 'note')).ok, false);
    assert.equal((await f.ports.experience!.read(context, 'foreign-project', 'entry')).ok, false);
  } finally { await f.close(); }
});

test('knowledge enqueue keeps delegated-source and project-policy guards and replay identities', async () => {
  const f = fixture();
  try {
    f.record.run.phase = 'running'; f.store.put('run', 'run', f.record);
    const ref = f.artifacts.createManaged('project', 'run', 'index.txt', 'index this', 'file', 'text/plain');
    assert.equal((await f.ports.knowledge!.request(context, call, { action: 'enqueue', sourceRef: ref })).ok, false);
    f.record.run.frozenInputRefs = [ref]; f.store.put('run', 'run', f.record);
    const first = await f.ports.knowledge!.request(context, call, { action: 'enqueue', sourceRef: ref });
    const replay = await f.ports.knowledge!.request(context, call, { action: 'enqueue', sourceRef: ref });
    assert.ok(first.ok && replay.ok); assert.equal((first.value as any).jobId, (replay.value as any).jobId);
    f.knowledge.options.agentIngestProjects = [];
    assert.equal((await f.ports.knowledge!.request(context, call, { action: 'enqueue', sourceRef: ref })).ok, false);
  } finally { await f.close(); }
});

test('capture replay and concurrent calls consult once, preserve provenance and cannot resurrect tombstones', async () => {
  const f = fixture(); let consultations = 0;
  const capture: ExperienceCapturePort = async prompt => { consultations++; assert.match(prompt.user, /facade spacing/); return captureAnswer; };
  try {
    const responses = await Promise.all(Array.from({ length: 6 }, () => f.ports.experience!.capture(context, 'run', capture)));
    assert.ok(responses.every(r => r.ok)); assert.equal(consultations, 1);
    const result = responses[0]!; assert.ok(result.ok);
    const entryId = result.value.entryIds[0]!;
    const detail = await f.ports.experience!.read(context, 'project', entryId);
    assert.ok(detail.ok); assert.equal(detail.value.sources[0]?.runId, 'run'); assert.equal(detail.value.entry.evidenceLevel, 'observed');
    const scope = { tenantId: 'owner', projectId: 'project', audience: 'project' as const };
    const memory = f.libraries.catalog.get(scope, entryId)!;
    assert.equal(f.libraries.catalog.revoke(scope, memory.sourceRefs[0]!.id), 1);
    assert.equal((await f.ports.experience!.read(context, 'project', entryId)).ok, false);
    assert.equal((await f.ports.experience!.recall(context, 'run', 'facade')).ok, true);
    const recall = await f.ports.experience!.recall(context, 'run', 'facade'); assert.ok(recall.ok); assert.equal(recall.value, undefined);
    const replay = await f.ports.experience!.capture(context, 'run', capture); assert.ok(replay.ok); assert.deepEqual(replay.value.entryIds, [entryId]); assert.equal(consultations, 1);
    assert.equal(f.libraries.catalog.get(scope, entryId)?.state, 'revoked');
  } finally { await f.close(); }
});

test('revocation during the capture gate prevents publication', async () => {
  const f = fixture();
  try {
    const result = await f.ports.experience!.capture(context, 'run', async () => { f.store.delete('membership', 'owner:project'); return captureAnswer; });
    assert.equal(result.ok, false);
    assert.deepEqual(f.libraries.catalog.list({ tenantId: 'owner', projectId: 'project', audience: 'project' }), []);
  } finally { await f.close(); }
});

test('AIMO_EXPERIENCE_AUTO off disables automatic capture and recall while manual writes remain available', async () => {
  const f = fixture(false); let consultations = 0;
  try {
    const captured = await f.ports.experience!.capture(context, 'run', async () => { consultations++; return captureAnswer; });
    assert.ok(captured.ok); assert.equal(captured.value.reason, 'auto_disabled'); assert.equal(consultations, 0);
    const manual = await f.ports.experience!.write(context, 'run', 'facade spacing'); assert.ok(manual.ok);
    const replay = await f.ports.experience!.write(context, 'run', 'facade spacing'); assert.ok(replay.ok); assert.equal(replay.value.entry.entryId, manual.value.entry.entryId);
    const recall = await f.ports.experience!.recall(context, 'run', 'facade'); assert.ok(recall.ok); assert.equal(recall.value, undefined);
    assert.equal((await f.ports.experience!.read(context, 'project', manual.value.entry.entryId)).ok, true);
  } finally { await f.close(); }
});

test('experience content remains isolated between two authorized principals sharing a project', async () => {
  const f = fixture();
  try {
    const captured = await f.ports.experience!.capture(context, 'run', gate); assert.ok(captured.ok);
    f.auth.grant('foreign', 'project');
    f.store.put('conversation', 'foreign-conversation', { principalId: 'foreign', summary: { projectId: 'project', conversationId: 'foreign-conversation' } });
    const foreign = { ...context, principalId: 'foreign', conversationId: 'foreign-conversation' };
    assert.equal((await f.ports.experience!.read(foreign, 'project', captured.value.entryIds[0]!)).ok, false);
    f.store.put('run', 'foreign-run', { ...f.record, principalId: 'foreign', run: { ...f.record.run, runId: 'foreign-run', conversationId: 'foreign-conversation' } });
    const recall = await f.ports.experience!.recall(foreign, 'foreign-run', 'facade'); assert.ok(recall.ok); assert.equal(recall.value, undefined);
  } finally { await f.close(); }
});

test('Durable capture gate waits behind foreground, admits two captures, and cancels queued work', async () => {
  const { withBackgroundCapture } = await import('../src/durable/experience.js');
  const f = fixture();
  const controller = new AbortController();
  try {
    f.record.run.phase = 'running'; f.store.put('run', 'run', f.record);
    let entered = 0;
    const queued = withBackgroundCapture(f, async () => { entered++; }, controller.signal);
    assert.equal(entered, 0);
    controller.abort(); await assert.rejects(queued, /abort/i);
    f.record.run.phase = 'terminal'; f.store.put('run', 'run', f.record);
    const releases: (() => void)[] = [];
    const work = () => withBackgroundCapture(f, () => { entered++; return new Promise<void>(resolve => releases.push(resolve)); });
    const first = work(), second = work();
    const waiting = new AbortController();
    const third = withBackgroundCapture(f, async () => { entered++; }, waiting.signal);
    assert.equal(entered, 2);
    waiting.abort(); await assert.rejects(third, /abort/i);
    releases.forEach(release => release()); await Promise.all([first, second]);
    await withBackgroundCapture(f, async () => { entered++; }); assert.equal(entered, 3);
  } finally { await f.close(); }
});
