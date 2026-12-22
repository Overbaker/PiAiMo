// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExperienceEntryDetail, ExperienceLibraryList } from '@aimo/contracts';
import { Store, id, now } from '../src/store.js';
import { Auth, credentialHash } from '../src/auth.js';
import { Artifacts } from '../src/artifacts.js';
import { CloudHttp } from '../src/http.js';
import type { RunRecord } from '../src/records.js';
import { CLOSE_WAIT_MS, ExperienceLibraries, MAX_CAPTURE_ATTEMPTS, MAX_RECALL_ENTRIES, RECALL_PREAMBLE, SHARED_LIBRARY_ID, experienceBackfillFromEnv, experienceTokens, type CaptureReceipt } from '../src/experience/libraries.js';
import { captureInputDigest, type CaptureContext, type CapturedEntry, type ExperienceGatePort } from '../src/experience/gate.js';
import { ManagedPiFactory, account, actor, eventually, serviceAt } from './support/round2.js';

/**
 * aimo-automatic-experience-libraries (2026-09-28): properties P1–P4 of design.md over the in-process
 * MemoryCatalog, then the service-level loop (finished run → capture → next run recalls with evidence),
 * switches, the shared library, manual writes, lifecycle and the HTTP routes. No model is called: the gate is scripted.
 */
function random(seed: number) {
  let state = seed % 2147483647 || 1;
  const next = () => (state = state * 16807 % 2147483647) / 2147483647;
  const int = (n: number) => Math.floor(next() * n);
  return { next, int, pick: <T>(values: readonly T[]): T => values[int(values.length)]!, chance: (p: number) => next() < p };
}
const WORDS = ['facade', 'louver', 'spacing', 'roof', 'grid', 'massing', 'tower', 'podium', 'shading', 'density', 'column', 'slab', '立面', '百叶', '屋顶', '网格', '体量', '退台'];
const gateEntry = (r: ReturnType<typeof random>, key: string): CapturedEntry => ({ key, kind: r.pick(['asked', 'worked', 'failed', 'parameter', 'method', 'host_fact']), title: `${key} ${r.pick(WORDS)} ${r.pick(WORDS)}`, summary: Array.from({ length: 3 + r.int(6) }, () => r.pick(WORDS)).join(' '), facts: Array.from({ length: r.int(3) }, () => r.pick(WORDS) + ' ' + r.int(1000)), general: r.chance(0.2), confidence: 0.6 + r.next() * 0.4 });

function harness(recallBytes?: number, gate?: ExperienceGatePort) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-xp-'));
  const store = new Store(join(directory, 'cloud'), true);
  const auth = new Auth(store, [{ principalId: 'u', accountName: 'u', displayName: 'U', credentialHash: credentialHash('xp-test-only'), projectIds: ['p1', 'p2'] }]);
  const artifacts = new Artifacts(store, auth, 'http://127.0.0.1', () => {});
  for (const projectId of ['p1', 'p2']) store.put('project', projectId, { projectId, name: 'Project ' + projectId, defaultBoardId: 'b-' + projectId, createdAt: now(), updatedAt: now() });
  const libraries = new ExperienceLibraries({ store, auth, artifacts }, { enabled: true, ...(gate ? { gate } : {}), ...(recallBytes !== undefined ? { recallBytes } : {}) });
  const user = { kind: 'user' as const, principalId: 'u', sessionId: '', csrfToken: '' };
  return { directory, store, auth, artifacts, libraries, user, close: () => { store.close(); rmSync(directory, { recursive: true, force: true }); } };
}
const record = (runId: string, projectId: string, intent: string, over: Partial<{ outcome: string; summary: string; executions: number; phase: string }> = {}): RunRecord => ({
  run: { runId, conversationId: 'c-' + runId, phase: over.phase ?? 'terminal', outcome: over.outcome ?? 'succeeded', acceptedAt: now(), revision: 3, eventCursor: 1, frozenInput: { intent, boardId: 'b', clientRequestId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] }, frozenInputRefs: [], executionSummaries: Array.from({ length: over.executions ?? 0 }, (_, i) => ({ executionId: runId + '-e' + i, outcome: 'succeeded', artifactRefs: [] })), artifactRefs: [], cancelSummary: { requested: false } },
  projectId, principalId: 'u', bundle: { manifest: { contentHash: 'x', skills: [] }, contents: {} }, modelState: 'stopped', metrics: { modelTurns: 0 }, ...(over.summary ? { completion: { summary: over.summary, verifiedAt: now() } } : {}),
} as unknown as RunRecord);
const scripted = (script: (context: CaptureContext) => CapturedEntry[], calls: string[] = []): ExperienceGatePort => async context => { calls.push(context.runId); return { text: JSON.stringify({ entries: script(context), reason: 'scripted' }), model: 'test/fast' }; };

test('P1 capture is idempotent per run: repeated and concurrent captures consult the gate once and yield one entry set', async () => {
  const calls: string[] = [];
  const h = harness(undefined, scripted(context => { const r = random(Number.parseInt(context.runId.slice(4), 10) + 7); return Array.from({ length: 1 + r.int(3) }, (_, i) => gateEntry(r, `topic-${context.runId}-${i}`)); }, calls));
  try {
    for (let seed = 1; seed <= 200; seed++) {
      const r = random(seed), runId = 'run-' + seed, rec = record(runId, r.pick(['p1', 'p2']), r.pick(WORDS) + ' ' + r.pick(WORDS), { executions: r.int(2) });
      const first = await h.libraries.capture(rec);
      const again = await Promise.all(Array.from({ length: 1 + r.int(3) }, () => h.libraries.capture(rec)));
      for (const receipt of again) assert.deepEqual(receipt, first, 'a replayed capture returns the original receipt');
      assert.equal(calls.filter(call => call === runId).length, 1, 'the gate is consulted once per run');
      assert.equal(first.state, 'captured'); assert.ok(first.entryIds.length >= 1);
    }
    assert.equal(calls.length, 200, 'two hundred runs, two hundred gate consultations');
    const total = h.libraries.entries(h.user, 'p1', '', 'all').total + h.libraries.entries(h.user, 'p2', '', 'all').total + h.libraries.entries(h.user, SHARED_LIBRARY_ID, '', 'all').total;
    assert.ok(total >= 200 && total <= 600, 'between one and three entries per run, none duplicated by replays');
  } finally { h.close(); }
});

test('P2 a same-identity rewrite supersedes and never deletes: one published entry per identity, all revisions readable, count monotone', async () => {
  const r = random(42);
  let script: CapturedEntry[] = [];
  const h = harness(undefined, scripted(() => script));
  try {
    let physical = 0;
    for (let round = 0; round < 200; round++) {
      const key = 'topic-' + r.int(12);
      // Identity is key + kind + environment (D4): the kind stays with the key, the content changes every round.
      script = [{ ...gateEntry(r, key), kind: key.endsWith('1') || key.endsWith('3') ? 'parameter' : 'worked', summary: `revision ${round} ` + r.pick(WORDS), general: false }];
      const receipt = await h.libraries.capture(record('run-' + round, 'p1', 'facade ' + key));
      assert.equal(receipt.state, 'captured'); assert.equal(receipt.entryIds.length, 1);
      const all = h.libraries.entries(h.user, 'p1', '', 'all').entries;
      assert.ok(all.length >= physical, 'entries are never physically removed'); physical = all.length;
      const published = h.libraries.entries(h.user, 'p1').entries.filter(e => e.title.startsWith(key + ' '));
      assert.equal(published.length, 1, `exactly one published entry for ${key}`);
      assert.equal(published[0]!.entryId, receipt.entryIds[0]);
      const detail = h.libraries.entry(h.user, 'p1', receipt.entryIds[0]!);
      for (const older of detail.supersedes ?? []) {
        const old = h.libraries.entry(h.user, 'p1', older);
        assert.equal(old.entry.state, 'superseded'); assert.equal(old.supersededBy, receipt.entryIds[0]);
        for (const version of old.versions) assert.ok(h.libraries.catalog.get({ tenantId: 'u', projectId: 'p1', audience: 'project' }, older, version.revision), 'every revision stays readable');
      }
    }
  } finally { h.close(); }
});

test('P3 recall stays inside the byte budget and eight entries, and the evidence sums to the injected bytes', async () => {
  const r = random(7);
  let script: CapturedEntry[] = [];
  const base = harness(undefined, scripted(() => script));
  try {
    for (let i = 0; i < 40; i++) { script = Array.from({ length: 1 + r.int(4) }, (_, j) => gateEntry(r, `lib-${i}-${j}`)); await base.libraries.capture(record('run-' + i, 'p1', r.pick(WORDS))); }
    for (let trial = 0; trial < 200; trial++) {
      const budget = 512 + r.int(32000 - 512);
      const libraries = new ExperienceLibraries({ store: base.store, auth: base.auth, artifacts: base.artifacts }, { enabled: true, recallBytes: budget });
      const query = Array.from({ length: 1 + r.int(5) }, () => r.pick(WORDS)).join(' ');
      const result = libraries.recall(record('q-' + trial, 'p1', query), query);
      if (!result) continue;
      const preamble = Buffer.byteLength(RECALL_PREAMBLE + '\n');
      assert.ok(Buffer.byteLength(result.text) <= budget + preamble, `text ${Buffer.byteLength(result.text)} within ${budget} + preamble`);
      assert.ok(result.evidence.entries.length <= MAX_RECALL_ENTRIES);
      assert.equal(result.evidence.bytes, result.evidence.entries.reduce((sum, e) => sum + e.bytes, 0)); assert.ok(result.evidence.bytes <= budget); assert.equal(result.evidence.budgetBytes, budget);
      assert.ok(result.text.startsWith(RECALL_PREAMBLE)); assert.match(result.text, /unverified|verified/);
    }
  } finally { base.close(); }
});

test('P4 provenance is complete: every entry names its run source, every fact its source, and every recalled entry resolves', async () => {
  const r = random(99);
  let script: CapturedEntry[] = [];
  const h = harness(undefined, scripted(() => script));
  try {
    const scope = { tenantId: 'u', projectId: 'p1', audience: 'project' as const };
    for (let i = 0; i < 200; i++) {
      script = Array.from({ length: 1 + r.int(3) }, (_, j) => gateEntry(r, `prov-${i}-${j}`));
      const rec = record('run-' + i, 'p1', r.pick(WORDS) + ' ' + r.pick(WORDS), { executions: r.int(2), summary: 'done ' + i });
      h.store.put('run', rec.run.runId, rec);
      const receipt = r.chance(0.8) ? await h.libraries.capture(rec) : { entryIds: [h.libraries.writeManual(h.user, 'p1', 'run-' + i, r.chance(0.5) ? 'note ' + i : undefined).entry.entryId] };
      for (const entryId of receipt.entryIds) {
        const libraryId = h.libraries.catalog.get(scope, entryId) ? 'p1' : SHARED_LIBRARY_ID;
        const detail: ExperienceEntryDetail = h.libraries.entry(h.user, libraryId, entryId);
        assert.ok(detail.sources.length >= 1); assert.ok(detail.sources.some(source => source.runId === rec.run.runId && source.projectId === 'p1'));
        const memory = h.libraries.catalog.get({ ...scope, projectId: libraryId }, entryId)!;
        const sourceKeys = new Set(memory.sourceRefs.map(ref => ref.id));
        assert.ok(memory.facts.length >= 1); for (const fact of memory.facts) for (const ref of fact.sourceRefs) assert.ok(sourceKeys.has(ref.id), 'fact sources are entry sources');
        assert.equal(detail.entry.evidenceLevel, rec.run.executionSummaries.length && memory.outcome === 'success' ? 'verified' : 'observed');
      }
    }
    for (let q = 0; q < 50; q++) {
      const query = r.pick(WORDS) + ' ' + r.pick(WORDS);
      const result = h.libraries.recall(record('recall-' + q, 'p1', query), query);
      if (!result) continue;
      for (const entry of result.evidence.entries) {
        const detail = h.libraries.entry(h.user, entry.libraryId, entry.entryId);
        assert.equal(detail.entry.revision, entry.revision); assert.ok(detail.recalledIn.some(x => x.runId === 'recall-' + q), 'the entry lists the run that recalled it');
      }
    }
  } finally { h.close(); }
});

test('service loop: a finished run is captured off the save path, the next run recalls it with evidence, the disabled library recalls nothing, the gate failing never touches the run', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-xp-service-'));
  const calls: CaptureContext[] = []; let mode: 'ok' | 'throw' | 'late' = 'ok';
  const gate: ExperienceGatePort = async (context, signal) => {
    calls.push(context);
    if (mode === 'throw') throw new Error('gate down');
    if (mode === 'late') await new Promise(resolve => signal.addEventListener('abort', resolve));
    const word = context.intent.split(/\s+/)[0]!.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    return { text: JSON.stringify({ entries: [{ key: 'topic-' + word, kind: 'worked', title: context.intent.slice(0, 80), summary: 'Summary of ' + context.intent, facts: ['fact one'], general: false, confidence: 0.9 }] }), model: 'test/fast' };
  };
  const service = serviceAt(join(directory, 'cloud'), new ManagedPiFactory(), true, { experience: { gate, gateSettings: { timeoutMs: 40, threshold: 0.6 } } });
  try {
    const project = service.createProject(actor, 'Facade study');
    const run = (intent: string) => { const conversation = service.createConversation(actor, project.projectId, { title: intent }); return service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent, boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] }); };
    const finished = async (runId: string) => { await eventually(() => service.getRun(actor, runId).run.phase === 'terminal', 'run did not finish'); await eventually(() => { const receipt = service.experience!.receipt(runId); return !!receipt && receipt.state !== 'pending'; }, 'capture did not settle'); return service.experience!.receipt(runId)!; };
    const first = run('Louver spacing study for the south facade');
    const receipt = await finished(first.runId);
    assert.equal(receipt.state, 'captured'); assert.equal(receipt.entryIds.length, 1); assert.equal(calls.length, 1);
    assert.equal(service.runView(actor, first.runId).experienceRecall, undefined, 'the first run had nothing to recall');
    const libraries: ExperienceLibraryList = service.experience!.libraries(actor);
    assert.deepEqual(libraries.libraries.map(l => [l.libraryId, l.entryCount]), [[SHARED_LIBRARY_ID, 0], [project.projectId, 1]]); assert.equal(libraries.autoCapture, true);

    const second = run('Louver spacing for the north facade');
    await finished(second.runId);
    const view = service.runView(actor, second.runId);
    assert.ok(view.experienceRecall, 'the second run recorded what it recalled');
    assert.deepEqual(view.experienceRecall!.entries.map(e => [e.entryId, e.libraryId, e.evidenceLevel]), [[receipt.entryIds[0], project.projectId, 'observed']]);
    const text = service.experience!.recalledText(second.runId)!;
    assert.ok(text.startsWith(RECALL_PREAMBLE)); assert.match(text, /Louver spacing study for the south facade/); assert.match(text, /unverified/);
    const detail = service.experience!.entry(actor, project.projectId, receipt.entryIds[0]!);
    assert.deepEqual(detail.recalledIn.map(r => r.runId), [second.runId]); assert.equal(detail.sources[0]!.runId, first.runId); assert.equal(detail.entry.recalledCount, 1);

    mode = 'throw';
    const third = run('Roof grid when the gate is down');
    const failed = await finished(third.runId);
    assert.equal(service.getRun(actor, third.runId).run.outcome, 'succeeded', 'a gate failure never changes the run');
    assert.equal(failed.state, 'fallback'); assert.equal(failed.reason, 'fallback:gate_failed');
    mode = 'late';
    const fourth = run('Roof grid when the gate is late');
    const late = await finished(fourth.runId);
    assert.equal(late.reason, 'fallback:timeout'); assert.equal(service.getRun(actor, fourth.runId).run.outcome, 'succeeded');
    mode = 'ok';

    service.experience!.setEnabled(actor, project.projectId, false);
    const fifth = run('Louver spacing again with the library off');
    const skipped = await finished(fifth.runId);
    assert.equal(skipped.state, 'skipped'); assert.equal(skipped.reason, 'library_disabled');
    assert.equal(service.runView(actor, fifth.runId).experienceRecall, undefined, 'a disabled library is not recalled');
    assert.equal(service.experience!.libraries(actor).libraries[1]!.enabled, false);
    service.experience!.setEnabled(actor, project.projectId, true);
    const sixth = run('Louver spacing once more');
    await finished(sixth.runId);
    assert.ok(service.runView(actor, sixth.runId).experienceRecall);
  } finally { await service.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('shared library: general high-confidence entries cross projects, are marked as shared, and stop when the shared library is off', async () => {
  const h = harness(undefined, scripted(context => [{ key: 'grid-rule', kind: 'method', title: 'Support grid density rule for ' + context.intent, summary: 'Start at 6 m and refine where the span exceeds 12 m.', facts: [], general: true, confidence: 0.95 }, { key: 'local-fact', kind: 'host_fact', title: 'Local grid document', summary: 'Grid document lives in p1.', facts: [], general: true, confidence: 0.7 }]));
  try {
    const receipt = await h.libraries.capture(record('run-1', 'p1', 'roof grid'));
    assert.equal(receipt.entryIds.length, 2);
    const shared = h.libraries.entries(h.user, SHARED_LIBRARY_ID).entries, local = h.libraries.entries(h.user, 'p1').entries;
    assert.deepEqual(shared.map(e => [e.title.slice(0, 12), e.originProjectId]), [['Support grid', 'p1']], 'general at >= 0.8 goes to the shared library with its origin');
    assert.deepEqual(local.map(e => e.title), ['Local grid document'], 'general below 0.8 stays in the project library');
    const fromOther = h.libraries.recall(record('run-2', 'p2', 'roof grid density'), 'roof grid density')!;
    assert.deepEqual(fromOther.evidence.entries.map(e => e.libraryId), [SHARED_LIBRARY_ID]); assert.match(fromOther.text, /\[shared, unverified/);
    h.libraries.setEnabled(h.user, SHARED_LIBRARY_ID, false);
    assert.equal(h.libraries.recall(record('run-3', 'p2', 'roof grid density'), 'roof grid density'), undefined);
    const afterOff = await h.libraries.capture(record('run-4', 'p2', 'roof grid again'));
    assert.equal(h.libraries.entries(h.user, 'p2').entries.length, 2, 'with the shared library off, general entries stay in their project library');
    assert.equal(afterOff.entryIds.length, 2);
  } finally { h.close(); }
});

test('manual write is deterministic and idempotent per run; lifecycle archives and restores at the displayed revision', async () => {
  const h = harness();
  try {
    assert.throws(() => h.libraries.writeManual(h.user, 'p1', 'missing', 'x'), /does not belong/);
    h.store.put('run', 'live', record('live', 'p1', 'still running', { phase: 'running' }));
    assert.throws(() => h.libraries.writeManual(h.user, 'p1', 'live', 'x'), /finished/);
    h.store.put('run', 'done', record('done', 'p1', 'Design the podium massing\nwith a 3 m setback', { summary: 'Delivered two massing options.', executions: 1 }));
    const first = h.libraries.writeManual(h.user, 'p1', 'done', 'The 3 m setback reads well from the street.');
    assert.equal(first.entry.kind, 'manual'); assert.equal(first.entry.title, 'The 3 m setback reads well from the street.'); assert.equal(first.entry.summary, 'Delivered two massing options.');
    assert.equal(first.entry.evidenceLevel, 'verified', 'a run with a succeeded execution is verified'); assert.equal(first.sources[0]!.trigger, 'manual');
    assert.deepEqual(first.facts, ['Design the podium massing', 'Delivered two massing options.', 'The 3 m setback reads well from the street.']);
    const second = h.libraries.writeManual(h.user, 'p1', 'done', 'another note');
    assert.equal(second.entry.entryId, first.entry.entryId, 'a second write for the same run returns the same entry');
    assert.equal(h.libraries.entries(h.user, 'p1').total, 1);
    assert.throws(() => h.libraries.lifecycle(h.user, first.entry.entryId, { libraryId: 'p1', action: 'archive', expectedRevision: first.entry.revision + 5 }), /changed/);
    const archived = h.libraries.lifecycle(h.user, first.entry.entryId, { libraryId: 'p1', action: 'archive', expectedRevision: first.entry.revision });
    assert.equal(archived.entry.state, 'archived'); assert.equal(h.libraries.entries(h.user, 'p1').total, 0); assert.equal(h.libraries.entries(h.user, 'p1', '', 'archived').total, 1);
    assert.equal(h.libraries.recall(record('r', 'p1', 'podium massing setback'), 'podium massing setback'), undefined, 'archived entries are not recalled');
    const restored = h.libraries.lifecycle(h.user, first.entry.entryId, { libraryId: 'p1', action: 'restore', expectedRevision: archived.entry.revision });
    // A verified entry is published by the catalog itself, so its first ledger reason is the qualification decision.
    assert.equal(restored.entry.state, 'published'); assert.deepEqual(restored.versions.map(v => [v.revision, v.state, v.reason]), [[1, 'published', 'qualified'], [2, 'archived', 'archive'], [3, 'published', 'restore']]);
    assert.ok(h.libraries.recall(record('r2', 'p1', 'podium massing setback'), 'podium massing setback'));
    assert.equal(h.libraries.entries(h.user, 'p1', 'setback').total, 1); assert.equal(h.libraries.entries(h.user, 'p1', 'zzz-nothing').total, 0);
    assert.throws(() => h.libraries.entries({ kind: 'user', principalId: 'stranger', sessionId: '', csrfToken: '' }, 'p1'), /not granted|no longer configured/);
    assert.throws(() => h.libraries.entries({ kind: 'device', deviceId: 'd' } as never, 'p1'), /signed-in users/);
  } finally { h.close(); }
});

test('tokens: CJK bigrams and latin words compare across languages', () => {
  assert.deepEqual([...experienceTokens('立面百叶 spacing 450mm')], ['立面', '面百', '百叶', 'spacing', '450mm']);
  assert.deepEqual([...experienceTokens('a')], []);
});

test('HTTP: the six experience routes serve the signed-in user and a service without libraries answers 503', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-xp-http-'));
  const service = serviceAt(join(directory, 'cloud'), new ManagedPiFactory(), true, { experience: { gate: scripted(() => [{ key: 'http-topic', kind: 'worked', title: 'HTTP topic', summary: 'It worked over HTTP.', facts: [], general: false, confidence: 0.9 }]) } });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000' }); await http.listen(0);
  const address = http.server.address() as { port: number }; const base = 'http://127.0.0.1:' + address.port;
  try {
    const login = await fetch(base + '/api/v1/auth/session', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:3000' }, body: JSON.stringify({ accountName: account.accountName, credential: 'round2-test-only' }) });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!, csrf = (await login.json() as { csrfToken: string }).csrfToken;
    const call = async (method: string, path: string, body?: unknown) => { const response = await fetch(base + path, { method, headers: { Cookie: cookie, Origin: 'http://127.0.0.1:3000', 'X-CSRF-Token': csrf, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: response.status, value: await response.json() as any }; };
    const project = service.createProject(actor, 'HTTP project');
    const conversation = service.createConversation(actor, project.projectId, { title: 't' });
    const run = service.submit(actor, conversation.conversationId, { clientRequestId: id(), intent: 'HTTP topic run', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    await eventually(() => service.getRun(actor, run.runId).run.phase === 'terminal', 'run'); await eventually(() => service.experience!.receipt(run.runId)?.state === 'captured', 'capture');
    const list = await call('GET', '/api/v1/experience/libraries');
    assert.equal(list.status, 200); assert.equal(list.value.libraries.length, 2); assert.equal(list.value.libraries[1].entryCount, 1);
    const entries = await call('GET', `/api/v1/experience/libraries/${project.projectId}/entries?query=http`);
    assert.equal(entries.status, 200); assert.equal(entries.value.entries.length, 1);
    const entryId = entries.value.entries[0].entryId as string;
    const detail = await call('GET', `/api/v1/experience/entries/${entryId}?library=${project.projectId}`);
    assert.equal(detail.status, 200); assert.equal(detail.value.entry.title, 'HTTP topic'); assert.equal(detail.value.sources[0].runId, run.runId);
    assert.equal((await call('GET', `/api/v1/experience/entries/${entryId}`)).status, 400, 'the library parameter is required');
    const written = await call('POST', '/api/v1/experience/entries', { projectId: project.projectId, runId: run.runId, note: 'Keep this.' });
    assert.equal(written.status, 200); assert.equal(written.value.entry.kind, 'manual');
    const archived = await call('POST', `/api/v1/experience/entries/${entryId}/lifecycle`, { libraryId: project.projectId, action: 'archive', expectedRevision: detail.value.entry.revision });
    assert.equal(archived.status, 200); assert.equal(archived.value.entry.state, 'archived');
    assert.equal((await call('POST', `/api/v1/experience/entries/${entryId}/lifecycle`, { libraryId: project.projectId, action: 'archive', expectedRevision: 1 })).status, 409);
    const patched = await call('PATCH', `/api/v1/experience/libraries/${project.projectId}`, { enabled: false });
    assert.equal(patched.status, 200); assert.equal(patched.value.enabled, false);
    assert.equal((await call('GET', '/api/v1/experience/libraries/other-project/entries')).status, 403);
    assert.equal((await fetch(base + '/api/v1/experience/libraries')).status, 401);
  } finally { await http.close(); await service.close(); rmSync(directory, { recursive: true, force: true }); }
  const off = mkdtempSync(join(tmpdir(), 'aimo-xp-off-'));
  const disabled = serviceAt(join(off, 'cloud'), new ManagedPiFactory(), true, { experience: false });
  const server = new CloudHttp(disabled, { publicUrl: 'http://127.0.0.1:3000' }); await server.listen(0);
  try {
    const port = (server.server.address() as { port: number }).port;
    const login = await fetch(`http://127.0.0.1:${port}/api/v1/auth/session`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:3000' }, body: JSON.stringify({ accountName: account.accountName, credential: 'round2-test-only' }) });
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/experience/libraries`, { headers: { Cookie: login.headers.get('set-cookie')!.split(';')[0]! } });
    assert.equal(response.status, 503); assert.equal(disabled.experience, undefined);
  } finally { await server.close(); await disabled.close(); rmSync(off, { recursive: true, force: true }); }
});

/** A gate whose behaviour the test switches: answer, time out (waits for the abort), fail, or answer junk. Counts calls and overlap. */
function switchable() {
  const state = { mode: 'ok' as 'ok' | 'late' | 'junk' | 'hang', calls: [] as string[], active: 0, maxActive: 0 };
  const gate: ExperienceGatePort = async (context, signal) => {
    state.calls.push(context.runId); state.active++; state.maxActive = Math.max(state.maxActive, state.active);
    try {
      // The gate bound's timer is unref'd (it never holds the process); a waiting test gate keeps the loop alive itself.
      if (state.mode === 'late') { const alive = setInterval(() => {}, 1000); try { await new Promise(resolve => signal.addEventListener('abort', resolve)); } finally { clearInterval(alive); } return { text: '{"entries":[]}' }; }
      if (state.mode === 'hang') { const alive = setInterval(() => {}, 1000); signal.addEventListener('abort', () => setTimeout(() => clearInterval(alive), 50)); return await new Promise<never>(() => {}); }
      await new Promise(resolve => setTimeout(resolve, 15));
      if (state.mode === 'junk') return { text: 'no json', model: 'test/fast' };
      return { text: JSON.stringify({ entries: [{ key: 'topic-' + context.runId, kind: 'worked', title: 'Worked on ' + context.intent, summary: context.intent, facts: [], general: false, confidence: 0.9 }] }), model: 'test/fast' };
    } finally { state.active--; }
  };
  return { state, gate };
}
const librariesFor = (h: ReturnType<typeof harness>, gate: ExperienceGatePort) => new ExperienceLibraries({ store: h.store, auth: h.auth, artifacts: h.artifacts }, { enabled: true, gate, gateSettings: { timeoutMs: 30, threshold: 0.6 } });

test('fallback retry (2026-09-29): a transient fallback gets one more consultation per input digest; captured, answered-invalid and spent receipts are final; new facts start over', async () => {
  const h = harness(), { state, gate } = switchable(), libraries = librariesFor(h, gate);
  try {
    const first = record('run-1', 'p1', 'louver spacing');
    state.mode = 'late';
    const timedOut = await libraries.capture(first);
    assert.deepEqual([timedOut.state, timedOut.reason, timedOut.attempts], ['fallback', 'fallback:timeout', 1]);
    state.mode = 'ok';
    const retried = await libraries.capture(first);
    assert.deepEqual([retried.state, retried.attempts, state.calls.length], ['captured', 2, 2], 'a timed-out capture of the same run is retried and captured');
    assert.deepEqual(await libraries.capture(first), retried); assert.equal(state.calls.length, 2, 'a successful capture is final');

    const second = record('run-2', 'p1', 'roof grid');
    state.mode = 'late';
    await libraries.capture(second); const spent = await libraries.capture(second);
    assert.deepEqual([spent.reason, spent.attempts], ['fallback:timeout', MAX_CAPTURE_ATTEMPTS]);
    assert.deepEqual(await libraries.capture(second), spent); assert.equal(state.calls.filter(c => c === 'run-2').length, 2, 'the retry budget for these facts is spent');
    state.mode = 'ok';
    const changed = await libraries.capture(record('run-2', 'p1', 'roof grid with a new summary', { summary: 'Delivered two grids.' }));
    assert.deepEqual([changed.state, changed.attempts], ['captured', 1], 'changed run facts are a new digest and are consulted again');

    state.mode = 'junk';
    const invalid = await libraries.capture(record('run-3', 'p1', 'podium massing'));
    assert.equal(invalid.reason, 'fallback:invalid_answer');
    state.mode = 'ok';
    assert.deepEqual(await libraries.capture(record('run-3', 'p1', 'podium massing')), invalid); assert.equal(state.calls.filter(c => c === 'run-3').length, 1, 'a model answer is never re-asked');

    // A receipt written before retries existed (no attempts) still has its one retry.
    const legacy = record('run-4', 'p2', 'tower slab'), digest = captureInputDigest(libraries.contextOf(legacy));
    h.store.put('xp:capture', 'run-4', { runId: 'run-4', state: 'fallback', reason: 'fallback:timeout', entryIds: [], latencyMs: 1584, rejectedSecrets: 0, rejectedInvalid: 0, at: now(), trigger: 'run_completed', inputDigest: digest } satisfies CaptureReceipt);
    const legacyRetry = await libraries.capture(legacy);
    assert.deepEqual([legacyRetry.state, legacyRetry.attempts], ['captured', 2]);

    // Concurrent requests for a retryable run share one consultation.
    state.mode = 'late'; await libraries.capture(record('run-5', 'p1', 'column grid')); state.mode = 'ok';
    const before = state.calls.length;
    const together = await Promise.all([1, 2, 3].map(() => libraries.capture(record('run-5', 'p1', 'column grid'))));
    assert.equal(state.calls.length - before, 1); assert.ok(together.every(r => r.state === 'captured' && r.entryIds[0] === together[0]!.entryIds[0]));
  } finally { await libraries.close(); h.close(); }
});

test('backfill: transient fallbacks younger than N days are retried newest first, one at a time, at most `limit` per pass; captured, spent, old and orphaned receipts are left alone', async () => {
  const h = harness(), { state, gate } = switchable(), libraries = librariesFor(h, gate);
  try {
    const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
    const receipt = (runId: string, over: Partial<CaptureReceipt>): CaptureReceipt => ({ runId, state: 'fallback', reason: 'fallback:timeout', entryIds: [], latencyMs: 1500, rejectedSecrets: 0, rejectedInvalid: 0, at: at(1), trigger: 'run_completed', ...over });
    const seed = (runId: string, hoursAgo: number, over: Partial<CaptureReceipt> = {}, stored = true) => {
      const rec = record(runId, 'p1', 'backfill ' + runId); if (stored) h.store.put('run', runId, rec);
      h.store.put('xp:capture', runId, receipt(runId, { at: at(hoursAgo), inputDigest: captureInputDigest(libraries.contextOf(rec)), ...over }));
    };
    seed('run-a', 1); seed('run-b', 2); seed('run-c', 3);
    seed('run-old', 8 * 24);
    seed('run-ok', 1, { state: 'captured', reason: 'one entry', entryIds: ['kept'] });
    seed('run-spent', 1, { attempts: 2 });
    seed('run-junk', 1, { reason: 'fallback:invalid_answer' });
    seed('run-gone', 1, {}, false);
    seed('run-live', 1); h.store.put('run', 'run-live', record('run-live', 'p1', 'backfill run-live', { phase: 'running' }));
    const okBefore = JSON.stringify(h.store.get('xp:capture', 'run-ok'));

    const first = await libraries.backfill({ maxAgeDays: 7, limit: 2 });
    assert.equal(first.retried, 2); assert.equal(first.captured, 2); assert.equal(state.maxActive, 1, 'sequential: one gate call at a time');
    assert.deepEqual(state.calls, ['run-a', 'run-b'], 'newest first');
    const second = await libraries.backfill({ maxAgeDays: 7, limit: 2 });
    assert.equal(second.retried, 1); assert.deepEqual(state.calls, ['run-a', 'run-b', 'run-c']);
    assert.ok(second.skipped >= 4, 'captured, spent, invalid, orphaned and still-running receipts are skipped');
    const third = await libraries.backfill({ maxAgeDays: 7, limit: 2 });
    assert.equal(third.retried, 0, 'idempotent: nothing left to retry'); assert.equal(state.calls.length, 3);
    assert.equal(JSON.stringify(h.store.get('xp:capture', 'run-ok')), okBefore, 'a captured receipt is never touched');
    assert.equal(libraries.receipt('run-old')!.reason, 'fallback:timeout'); assert.equal(libraries.receipt('run-spent')!.attempts, 2);
    for (const runId of ['run-a', 'run-b', 'run-c']) assert.equal(libraries.receipt(runId)!.state, 'captured');

    // A backfill that keeps failing spends each run's single retry and stops there.
    seed('run-d', 1); state.mode = 'late';
    assert.equal((await libraries.backfill()).fallback, 1); assert.equal((await libraries.backfill()).retried, 0);
    assert.deepEqual(experienceBackfillFromEnv({}), { maxAgeDays: 7, limit: 50 });
    assert.deepEqual(experienceBackfillFromEnv({ AIMO_EXPERIENCE_BACKFILL_DAYS: '3', AIMO_EXPERIENCE_BACKFILL_LIMIT: '10' }), { maxAgeDays: 3, limit: 10 });
    assert.equal(experienceBackfillFromEnv({ AIMO_EXPERIENCE_BACKFILL_DAYS: '0' }), false);
  } finally { await libraries.close(); h.close(); }
});

test('close: in-flight captures are aborted, not awaited to their bound; the receipt says aborted and the next start retries it', async () => {
  const h = harness(), { state, gate } = switchable();
  const libraries = new ExperienceLibraries({ store: h.store, auth: h.auth, artifacts: h.artifacts }, { enabled: true, gate, gateSettings: { timeoutMs: 60_000, threshold: 0.6 } });
  try {
    state.mode = 'hang';
    const rec = record('run-close', 'p1', 'facade louvers'); h.store.put('run', 'run-close', rec);
    const capture = libraries.capture(rec);
    await eventually(() => state.calls.length === 1, 'gate not called');
    const started = Date.now(); await libraries.close();
    assert.ok(Date.now() - started < CLOSE_WAIT_MS, 'close does not wait for the 60 s gate bound');
    const receipt = await capture;
    assert.deepEqual([receipt.state, receipt.reason], ['fallback', 'fallback:aborted']);
    state.mode = 'ok';
    const restarted = librariesFor(h, gate);
    const report = await restarted.backfill();
    assert.equal(report.captured, 1); assert.equal(restarted.receipt('run-close')!.state, 'captured');
    await restarted.close();
  } finally { h.close(); }
});

test('recall pages beyond 1000, caches revisions and prioritizes relevance over freshness', () => {
  const h = harness();
  try {
    const source = record('seed-record', 'p1', 'roof drainage'); h.store.put('run', source.run.runId, source);
    const entry = h.libraries.writeManual(h.user, 'p1', source.run.runId);
    const scope = { tenantId: 'u', projectId: 'p1', audience: 'project' as const };
    const seed = h.libraries.catalog.get(scope, entry.entry.entryId)!;
    const prefix = h.libraries.catalog.list(scope)[0]!.key.slice(0, -seed.id.length);
    h.store.transaction(() => {
      h.store.delete('xp:memories', prefix + seed.id);
      for (let i = 0; i < 1005; i++) {
        const id = String(i).padStart(6, '0');
        h.store.put('xp:memories', prefix + id, { ...seed, id, identity: 'case-' + id, abstract: i === 1004 ? 'roof drainage' : 'roof', overview: '', facts: [], updatedAt: i === 1004 ? 1 : Date.now() });
      }
    });
    const query = record('query', 'p1', 'roof drainage');
    const first = h.libraries.recall(query, 'roof drainage')!;
    assert.equal(first.evidence.entries[0]!.entryId, '001004');
    assert.equal(h.libraries.recallMetrics('query')!.coverage, 'complete');
    h.libraries.recall(query, 'roof drainage');
    assert.equal(h.libraries.recallMetrics('query')!.cacheHits, 1005);
    const last = h.libraries.catalog.get(scope, '001004')!;
    h.store.put('xp:memories', prefix + last.id, { ...last, revision: last.revision + 1, abstract: 'unrelated' });
    assert.ok(!h.libraries.recall(query, 'roof drainage')!.evidence.entries.some(e => e.entryId === last.id));
    h.store.put('xp:memories', prefix + last.id, { ...last, revision: last.revision + 2, state: 'archived' });
    assert.ok(!h.libraries.recall(query, 'roof drainage')!.evidence.entries.some(e => e.entryId === last.id));
    h.auth.replaceAccounts([{ ...h.auth.accounts[0]!, projectIds: ['p2'] }]);
    assert.throws(() => h.libraries.recall(query, 'roof drainage'));
  } finally { h.close(); }
});

test('Durable freezes empty and nonempty recall, persists input and coalesces terminal capture off delivery', async () => {
  const { freezeDurableExperience, queueDurableExperience } = await import('../src/durable/experience.js');
  let finish!: () => void, calls = 0;
  const h = harness(undefined, async () => { calls++; await new Promise<void>(resolve => { finish = resolve; }); return { text: '{"entries":[],"reason":"none"}', model: 'test' }; });
  const sessions = { store: h.store, auth: h.auth, experience: h.libraries };
  try {
    const source = record('source-record', 'p1', 'roof drainage'); h.store.put('run', source.run.runId, source);
    h.libraries.writeManual(h.user, 'p1', source.run.runId);
    const next = record('next', 'p1', 'roof drainage', { phase: 'running' });
    const submission = { text: 'roof drainage', content: 'roof drainage', frozenInput: next.run.frozenInput, artifactRefs: [] };
    const frozen = freezeDurableExperience(sessions, next, submission);
    assert.match(frozen.text, /Recalled experience/);
    assert.ok(next.run.experienceRecall);
    h.libraries.setEnabled(h.user, 'p1', false);
    assert.deepEqual(freezeDurableExperience(sessions, next, submission), frozen);
    const empty = record('empty-frozen', 'p1', 'roof drainage', { phase: 'running' });
    assert.deepEqual(freezeDurableExperience(sessions, empty, submission), submission);
    h.libraries.setEnabled(h.user, 'p1', true);
    assert.deepEqual(freezeDurableExperience(sessions, empty, submission), submission, 'empty recall remains frozen after library reenabled');
    next.run.phase = 'terminal'; next.run.outcome = 'succeeded'; h.store.put('run', 'next', next);
    queueDurableExperience(sessions, 'next'); queueDurableExperience(sessions, 'next');
    assert.equal(calls, 0, 'capture does not block the delivery call');
    await eventually(() => calls === 1);
    assert.equal(h.store.require<RunRecord>('run', 'next').run.phase, 'terminal');
    finish(); await eventually(() => h.store.get<{state:string}>('durable_experience_capture', 'next')?.state === 'done');
    queueDurableExperience(sessions, 'next');
    assert.equal(calls, 1);
    assert.ok(h.store.require<{elapsedMs:number}>('durable_experience_capture', 'next').elapsedMs >= 0);
  } finally { await h.libraries.close(); h.close(); }
});

test('capture rechecks authorization after model work and never publishes revoked project facts', async () => {
  let release!: () => void;
  const h = harness(undefined, async () => {
    await new Promise<void>(resolve => { release = resolve; });
    return { text: JSON.stringify({ entries: [{ key: 'roof', kind: 'worked', title: 'roof drainage', summary: 'drain roof safely', facts: [], general: false, confidence: 0.99 }], reason: 'observed' }), model: 'test' };
  });
  try {
    const pending = h.libraries.capture(record('revoked', 'p1', 'roof drainage'));
    await eventually(() => !!release);
    h.auth.replaceAccounts([{ ...h.auth.accounts[0]!, projectIds: ['p2'] }]);
    release();
    assert.equal((await pending).state, 'fallback');
    assert.equal(h.libraries.catalog.list({ tenantId: 'u', projectId: 'p1', audience: 'project' }).length, 0);
  } finally { await h.libraries.close(); h.close(); }
});

test('Durable capture queue resumes interrupted work with bounded concurrency and retains failure separately', async () => {
  const { resumeDurableExperience, queueDurableExperience } = await import('../src/durable/experience.js');
  let active = 0, peak = 0;
  const releases: (() => void)[] = [];
  const h = harness(undefined, async () => {
    peak = Math.max(peak, ++active);
    await new Promise<void>(resolve => releases.push(resolve)); active--;
    return { text: '{"entries":[],"reason":"none"}', model: 'test' };
  });
  const sessions = { store: h.store, auth: h.auth, experience: h.libraries };
  try {
    const queuedAt = new Date(Date.now() - 1000).toISOString();
    for (let i = 0; i < 4; i++) {
      const run = record('queued-' + i, 'p1', 'roof drainage'); h.store.put('run', run.run.runId, run);
      h.store.put('durable_experience_capture', run.run.runId, { runId: run.run.runId, state: i === 0 ? 'running' : 'queued', queuedAt });
    }
    resumeDurableExperience(sessions);
    await eventually(() => releases.length === 2);
    assert.equal(peak, 2); releases.splice(0).forEach(resolve => resolve());
    await eventually(() => releases.length === 2); releases.splice(0).forEach(resolve => resolve());
    await eventually(() => h.store.get<{state:string}>('durable_experience_capture', 'queued-3')?.state === 'done');
    assert.equal(peak, 2);
    assert.equal(h.store.require<{queuedAt:string}>('durable_experience_capture', 'queued-0').queuedAt, queuedAt);
    const forbidden = record('forbidden', 'p2', 'roof'); h.store.put('run', 'forbidden', forbidden);
    h.auth.replaceAccounts([{ ...h.auth.accounts[0]!, projectIds: ['p1'] }]);
    queueDurableExperience(sessions, 'forbidden');
    await eventually(() => h.store.get<{state:string}>('durable_experience_capture', 'forbidden')?.state === 'failed');
    assert.equal(h.store.require<RunRecord>('run', 'forbidden').run.outcome, 'succeeded');
  } finally { releases.splice(0).forEach(resolve => resolve()); await h.libraries.close(); h.close(); }
});

test('Durable restart retains pending capture until grace expiry and bounds fallback retries', async () => {
  const { resumeDurableExperience } = await import('../src/durable/experience.js');
  let calls = 0;
  const h = harness(undefined, async () => { calls++; return { text: '{"entries":[],"reason":"none"}', model: 'test' }; });
  const sessions = { store: h.store, auth: h.auth, experience: h.libraries };
  try {
    const run = record('pending-restart', 'p1', 'roof'); h.store.put('run', run.run.runId, run);
    const pending: CaptureReceipt = { runId: run.run.runId, state: 'pending', reason: 'gate', entryIds: [], latencyMs: 0, rejectedSecrets: 0, rejectedInvalid: 0, at: new Date(Date.now() - 104000).toISOString(), trigger: 'run_completed', attempts: 1, inputDigest: captureInputDigest(h.libraries.contextOf(run)) };
    h.store.put('xp:capture', run.run.runId, pending);
    h.store.put('durable_experience_capture', run.run.runId, { runId: run.run.runId, state: 'running', queuedAt: now() });
    resumeDurableExperience(sessions);
    await eventually(() => !!h.store.get<{nextAttemptAt:number}>('durable_experience_capture', run.run.runId)?.nextAttemptAt);
    assert.equal(calls, 0);
    assert.equal(h.store.get<{state:string}>('durable_experience_capture', run.run.runId)!.state, 'queued');
    assert.equal(h.store.get<{finishedAt?:string}>('durable_experience_capture', run.run.runId)!.finishedAt, undefined);
    await eventually(() => h.store.get<{state:string}>('durable_experience_capture', run.run.runId)?.state === 'done');
    assert.equal(calls, 1); assert.equal(h.libraries.receipt(run.run.runId)!.attempts, 2);
    const exhausted = record('exhausted-restart', 'p1', 'roof'); h.store.put('run', exhausted.run.runId, exhausted);
    h.store.put('xp:capture', exhausted.run.runId, { ...pending, runId: exhausted.run.runId, attempts: 2 });
    h.store.put('durable_experience_capture', exhausted.run.runId, { runId: exhausted.run.runId, state: 'queued', queuedAt: now() });
    resumeDurableExperience(sessions);
    await eventually(() => h.store.get<{state:string}>('durable_experience_capture', exhausted.run.runId)?.state === 'failed');
    assert.equal(calls, 1);
  } finally { await h.libraries.close(); h.close(); }
});

test('Durable transient model fallback retries once then records failed capture', async () => {
  const { queueDurableExperience } = await import('../src/durable/experience.js');
  let calls = 0;
  const h = harness(undefined, async () => { calls++; throw new Error('transient'); });
  try {
    const run = record('fallback-retry', 'p1', 'roof'); h.store.put('run', run.run.runId, run);
    queueDurableExperience({ store: h.store, auth: h.auth, experience: h.libraries }, run.run.runId);
    await eventually(() => h.store.get<{state:string}>('durable_experience_capture', run.run.runId)?.state === 'failed');
    assert.equal(calls, 2); assert.equal(h.libraries.receipt(run.run.runId)!.attempts, 2);
    assert.equal(h.store.get<{captureState:string}>('durable_experience_capture', run.run.runId)!.captureState, 'fallback');
    assert.equal(h.store.require<RunRecord>('run', run.run.runId).run.outcome, 'succeeded');
  } finally { await h.libraries.close(); h.close(); }
});

test('Durable foreground defers new captures but waiting for human input does not starve learning', async () => {
  const { queueDurableExperience } = await import('../src/durable/experience.js');
  let calls = 0;
  const h = harness(undefined, async () => { calls++; return { text: '{"entries":[],"reason":"none"}', model: 'test' }; });
  const sessions = { store: h.store, auth: h.auth, experience: h.libraries };
  try {
    const foreground = { ...record('foreground', 'p1', 'facade', { phase: 'running' }), durable: true };
    h.store.put('run', foreground.run.runId, foreground);
    h.store.put('durable_active_run', foreground.run.conversationId, foreground.run.runId);
    const source = record('source-background', 'p1', 'roof'); h.store.put('run', source.run.runId, source);
    queueDurableExperience(sessions, source.run.runId);
    await new Promise<void>(resolve => setTimeout(resolve, 50));
    assert.equal(calls, 0);
    const queued = h.store.require<{state:string;queuedAt:string}>('durable_experience_capture', source.run.runId);
    assert.equal(queued.state, 'queued');
    foreground.run.phase = 'waiting_input'; h.store.put('run', foreground.run.runId, foreground);
    await eventually(() => h.store.get<{state:string}>('durable_experience_capture', source.run.runId)?.state === 'done');
    assert.equal(calls, 1);
    assert.equal(h.store.require<{queuedAt:string}>('durable_experience_capture', source.run.runId).queuedAt, queued.queuedAt);
    assert.equal(h.store.require<RunRecord>('run', foreground.run.runId).run.phase, 'waiting_input');
  } finally { await h.libraries.close(); h.close(); }
});
