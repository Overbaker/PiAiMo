// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertContract } from '@aimo/contracts';
import type { DesignDocumentVersionPage, DiscoveredTarget, DiscoveryResult, TargetAddress } from '@aimo/contracts';
import type { Actor } from '../src/auth.js';
import { credentialHash } from '../src/auth.js';
import { Store, CloudError } from '../src/store.js';
import type { RunRecord } from '../src/records.js';
import type { ProjectResource } from '../src/design-workflows/model.js';
import { DesignResourceGraph } from '../src/design-workflows/resource-graph.js';
import { documentIdentity, lineageRecord, observeDocumentDiscovery, observedDocument, trackRunDocuments, trackedDocument } from '../src/design-workflows/document-lineage.js';
import { documentStatus } from '../src/design-workflows/document-status.js';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';

const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
const path = 'D:\\project\\model.3dm';
const iso = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
const target = (n: number): TargetAddress => ({ kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: '22222222-2222-4222-8222-' + String(n).padStart(12, '0') });
const identity = (n: number) => documentIdentity(target(n))!;
const document = (n = 1, filePath: string | undefined = path, modified: boolean | undefined = false, size = 10): DiscoveredTarget => ({
  target: target(n), displayName: 'model.3dm', availability: 'Ready', observation: { state: 'available', observedAt: iso(0) },
  ...(filePath ? { filePath, fileInfo: { size, mtime: iso(size) } } : {}), ...(modified !== undefined ? { modified } : {}),
});
const discovery = (targets: DiscoveredTarget[], n = 0): DiscoveryResult => ({
  targets: { deviceId: 'device', observedAt: iso(n), completeness: 'complete', targets },
  capabilities: { deviceId: 'device', observedAt: iso(n), completeness: 'complete', catalogHash: 'sha256:' + '0'.repeat(64), routerStatus: 'Ready', hostStatus: 'Ready', operations: [], codeLanes: [], supportsHostContinuation: false },
});
function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-lineage-')), store = new Store(directory, true);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  let online = true;
  const graph = new DesignResourceGraph(store, (a, projectId) => { if (a.kind !== 'user' || a.principalId !== 'owner' || projectId !== 'project') throw new CloudError(403, 'project_forbidden', 'auth', 'Forbidden.'); }, undefined, {
    deviceOnline: () => online,
    document: (_a, _p, value) => { const entry = online ? observedDocument(store, value) : undefined; return { observed: !!entry, ...(entry?.filePath ? { filePath: entry.filePath } : {}) }; },
  });
  const observe = (values: DiscoveredTarget[], n = 0) => observeDocumentDiscovery(store, 'device', discovery(values, n), iso(n));
  const create = (n = 1) => graph.create(actor, 'project', 'file', 'model.3dm', undefined, undefined, { fromDocument: identity(n) });
  const current = (id: string) => store.require<ProjectResource>('design_resource', id);
  const status = (id: string) => graph.list(actor, 'project').resources.find(value => value.resourceId === id)!.documentStatus!;
  const run = (selectedTarget: TargetAddress | undefined = target(1)) => {
    const value = { projectId: 'project', principalId: 'owner', run: { runId: 'run', conversationId: 'conversation', phase: 'running', ...(selectedTarget ? { selectedTarget } : {}), frozenInput: { inputResourceIds: [] } } } as unknown as RunRecord;
    store.put('run', 'run', value); return value;
  };
  return { store, graph, observe, create, current, status, run, offline: () => { online = false; } };
}

test('a second live copy never replaces the current copy, even on explicit selection', t => {
  const f = fixture(t); f.observe([document(1), document(2)]);
  const resource = f.create();
  assert.deepEqual(f.create(2).liveDocument, identity(1));
  assert.deepEqual(f.graph.attachWorkingCopy(actor, 'project', resource.resourceId, identity(2)).liveDocument, identity(1));
  assert.equal(f.current(resource.resourceId).revision, 0);
});

test('a present but not-ready target is retained; incomplete discovery does not retire it', t => {
  const f = fixture(t); f.observe([document()]); const resource = f.create();
  const busy = document(); busy.availability = 'Unknown'; delete busy.modified; delete busy.filePath; delete busy.fileInfo;
  f.observe([busy, document(2)], 1);
  assert.deepEqual(f.create(2).liveDocument, identity(1));
  assert.equal(f.status(resource.resourceId).state, 'unknown');
  const partial = discovery([], 2); partial.targets.completeness = 'partial';
  observeDocumentDiscovery(f.store, 'device', partial, iso(2));
  assert.deepEqual(f.current(resource.resourceId).liveDocument, identity(1));
});

test('disappearance preserves the last modified observation; reopening is only a candidate', t => {
  const f = fixture(t); f.observe([document(1, path, true)]);
  const resource = f.create(); f.observe([document(1, path, true)], 1); f.observe([], 2);
  const previous = lineageRecord(f.store, f.current(resource.resourceId)).previousLiveDocument!;
  assert.equal(previous.lastModified, true); assert.equal(previous.lastModifiedObservedAt, iso(1));
  assert.equal(previous.lastObservedAt, iso(1)); assert.ok(previous.attachedAt);
  assert.deepEqual(f.status(resource.resourceId), { state: 'closed', lastSessionModified: true, lastLiveDocument: identity(1) });
  f.observe([document(2, path, false, 20)], 3);
  assert.equal(f.current(resource.resourceId).liveDocument, undefined);
  assert.deepEqual(f.status(resource.resourceId), { state: 'reattach_ready', lastSessionModified: true, lastLiveDocument: identity(1) });
});

test('an unfinished run prevents canvas replacement; explicit selection attaches without rebinding the run', t => {
  const f = fixture(t); f.observe([document()]); const resource = f.create(), run = f.run();
  f.observe([document(2)], 1);
  assert.equal(f.create(2).liveDocument, undefined);
  const attached = f.graph.attachWorkingCopy(actor, 'project', resource.resourceId, identity(2));
  assert.deepEqual(attached.liveDocument, identity(2));
  assert.deepEqual(f.store.require<RunRecord>('run', 'run'), run);
  assert.deepEqual(lineageRecord(f.store, attached).previousLiveDocument?.target, identity(1));
});

test('without an unfinished reference a user canvas open confirms the candidate', t => {
  const f = fixture(t); f.observe([document()]); const resource = f.create();
  const run = f.run(); run.run.phase = 'terminal'; f.store.put('run', 'run', run);
  f.observe([document(2)], 1);
  const attached = f.create(2);
  assert.equal(attached.resourceId, resource.resourceId); assert.deepEqual(attached.liveDocument, identity(2));
  assert.equal(attached.revision, 0); assert.equal(f.status(resource.resourceId).state, 'synced');
});

test('pathless run targets become tracked on first save, with a manual first version', t => {
  const f = fixture(t), unsaved = document(); delete unsaved.filePath; delete unsaved.fileInfo;
  f.observe([unsaved]); trackRunDocuments(f.store, f.run());
  assert.equal(f.store.all('design_resource').length, 0);
  f.observe([document()], 1); f.observe([document()], 2);
  const resource = f.store.all<ProjectResource>('design_resource')[0]!;
  assert.deepEqual(resource.liveDocument, identity(1));
  const versions = f.graph.listDocumentVersions(actor, resource.resourceId).versions;
  assert.equal(versions.length, 1); assert.equal(versions[0]!.source, 'manual'); assert.equal(versions[0]!.first, undefined);
});

test('a pathless canvas document is tracked on save; unrelated discovered files are not imported', t => {
  const f = fixture(t), unsaved = document(); delete unsaved.filePath; delete unsaved.fileInfo;
  f.observe([unsaved]);
  f.graph.create(actor, 'project', 'live_document', 'Unsaved', undefined, undefined, { liveDocument: identity(1) });
  f.observe([document(), document(2, 'D:\\unrelated.3dm')], 1);
  const files = f.store.all<ProjectResource>('design_resource').filter(value => value.kind === 'file');
  assert.equal(files.length, 1); assert.equal(f.graph.listDocumentVersions(actor, files[0]!.resourceId).versions[0]!.source, 'manual');
});

test('run tracking covers selected and working-set edit/output targets, including handle metadata', t => {
  const f = fixture(t);
  f.observe([document(1), document(2, 'D:\\edit.3dm'), document(3, 'D:\\output.3dm'), document(4, 'D:\\read.3dm')]);
  const selected = target(1); assert.equal(selected.kind, 'host_selector');
  const handle = { kind: 'host_handle', deviceId: selected.deviceId, opaqueHandle: 'opaque', metadata: { ...identity(1), scope: 'RhinoDocument' } } as TargetAddress;
  const run = f.run(handle);
  f.store.put('working_set', 'conversation', { entries: [{ role: 'edit', target: target(2), outputTarget: target(3) }, { role: 'read', target: target(4) }] });
  trackRunDocuments(f.store, run); trackRunDocuments(f.store, run);
  const files = f.store.all<ProjectResource>('design_resource');
  assert.equal(files.length, 3); assert.ok(files.every(value => value.title === 'model.3dm' && value.liveDocument));
  const resource = files.find(value => value.location && 'deviceId' in value.location && value.location.path === 'D:\\edit.3dm')!;
  f.observe([document(5, 'D:\\edit.3dm')], 1);
  assert.equal(f.graph.create(actor, 'project', 'file', 'edit', undefined, undefined, { fromDocument: identity(5) }).liveDocument, undefined);
  assert.equal(f.status(resource.resourceId).state, 'reattach_ready');
});

test('Save As creates a canonical new path, retains ancestry and retires only that target on the old path', t => {
  const f = fixture(t); f.observe([document(1, path, true)]); const old = f.create();
  f.observe([document(1, path, true)], 1);
  f.observe([document(1, 'D:\\project\\v2.3dm', false, 30)], 2);
  const files = f.store.all<ProjectResource>('design_resource'), next = files.find(value => value.resourceId !== old.resourceId)!;
  assert.equal(files.length, 2); assert.deepEqual(next.liveDocument, identity(1));
  assert.equal(lineageRecord(f.store, next).derivedFrom, old.resourceId);
  assert.equal(lineageRecord(f.store, f.current(old.resourceId)).previousLiveDocument?.lastModified, true);
  assert.equal(f.status(old.resourceId).state, 'closed');
  f.observe([document(1, 'D:\\project\\v2.3dm', false, 30)], 3);
  assert.equal(f.store.all('design_resource').length, 2);
  assert.equal(f.create().resourceId, next.resourceId);
});

test('versions append only on metadata change, with aimo then manual then external attribution', t => {
  const f = fixture(t); f.observe([document(1, path, true)]); const resource = f.create();
  f.observe([document(1, path, true)], 1); f.observe([document(1, path, true)], 2);
  assert.equal(f.graph.listDocumentVersions(actor, resource.resourceId).versions.length, 1);
  f.store.put('execution', 'write', { submit: { projectId: 'project', runId: 'run', executionId: 'write', target: target(1), operationOrCode: { kind: 'operation', name: 'save_document' } }, finishedAt: iso(3), snapshot: { outcome: 'succeeded', dispatchState: 'terminal' } });
  f.observe([document(1, path, false, 20)], 4);
  let version = f.graph.listDocumentVersions(actor, resource.resourceId).versions[0]!;
  assert.equal(version.source, 'aimo'); assert.equal(version.runId, 'run'); assert.equal(version.executionId, 'write');
  f.observe([document(1, path, true, 20)], 5); f.observe([document(1, path, false, 30)], 6);
  assert.equal(f.graph.listDocumentVersions(actor, resource.resourceId).versions[0]!.source, 'manual');
  f.observe([], 7); f.observe([document(2, path, false, 40)], 8);
  version = f.graph.listDocumentVersions(actor, resource.resourceId).versions[0]!;
  assert.equal(version.source, 'external'); assert.equal(version.executionId, undefined);
  const unavailable = document(2); unavailable.fileInfo = { unavailable: 'access_denied' };
  f.observe([unavailable], 9);
  assert.equal(f.graph.listDocumentVersions(actor, resource.resourceId).versions.length, 4);
  for (const value of f.store.all<Record<string, unknown>>('document_version')) {
    assert.ok(Object.keys(value).every(key => ['resourceId', 'seq', 'observedAt', 'size', 'mtime', 'source', 'runId', 'executionId', 'first'].includes(key)));
  }
});

test('foreign, failed, read-only, rolled-back and wrong-target executions do not claim a version', t => {
  for (const change of [{ projectId: 'foreign' }, { outcome: 'failed' }, { mutatesRhino: false }, { target: target(2) }, { rolledBack: true }, { finishedAt: iso(0) }, { finishedAt: iso(5) }]) {
    const f = fixture(t); f.observe([document()]); const resource = f.create(); f.observe([document()], 1);
    f.store.put('execution', 'write', { submit: { projectId: 'projectId' in change ? change.projectId : 'project', runId: 'run', executionId: 'write', target: 'target' in change ? change.target : target(1), operationOrCode: { kind: 'operation', name: 'query' } },
      finishedAt: 'finishedAt' in change ? change.finishedAt : iso(2), snapshot: { outcome: 'outcome' in change ? change.outcome : 'succeeded', dispatchState: 'terminal' },
      mutatesRhino: 'mutatesRhino' in change ? change.mutatesRhino : true, result: { report: { effects: { rolledBack: 'rolledBack' in change && change.rolledBack } } } });
    f.observe([document(1, path, false, 20)], 3);
    assert.equal(f.graph.listDocumentVersions(actor, resource.resourceId).versions[0]!.source, 'external', JSON.stringify(change));
  }
});

test('legacy resources receive a first external record; retention keeps 200 and counts omitted versions', t => {
  const f = fixture(t); f.observe([document()]); const resource = f.create();
  f.store.delete('document_lineage', resource.resourceId);
  f.observe([document()], 1);
  assert.deepEqual(f.graph.listDocumentVersions(actor, resource.resourceId).versions.map(value => [value.source, value.first]), [['external', true]]);
  for (let i = 2; i <= 205; i++) f.observe([document(1, path, false, i + 10)], i);
  assert.equal(f.store.all('document_version').length, 200);
  let cursor: string | undefined, seqs: number[] = [];
  do {
    const page = f.graph.listDocumentVersions(actor, resource.resourceId, cursor); assertContract('DesignDocumentVersionPage', page);
    assert.equal(page.omitted, 5); seqs.push(...page.versions.map(value => value.seq)); cursor = page.nextCursor;
  } while (cursor);
  assert.deepEqual(seqs, Array.from({ length: 200 }, (_, i) => 205 - i));
  assert.throws(() => f.graph.listDocumentVersions(actor, resource.resourceId, '0'), (error: unknown) => error instanceof CloudError && error.status === 400);
});

test('document state is unique, offline first, unknown for old hosts, and independent of metadata (seeded)', () => {
  const states = ['offline', 'reattach_ready', 'closed', 'modified', 'synced', 'untracked', 'unknown'];
  for (const seed of [3, 17, 101, 4099, 65537]) {
    let value = seed; const next = () => (value = value * 16807 % 2147483647) / 2147483647;
    for (let i = 0; i < 1000; i++) {
      const facts = { online: next() > .3, currentObserved: next() > .4, samePathOpen: next() > .5, untracked: next() > .8, modified: [undefined, true, false][Math.floor(next() * 3)] };
      const actual = documentStatus(facts);
      assertContract('DesignDocumentStatus', actual); assert.equal(states.filter(state => state === actual.state).length, 1);
      if (!facts.online) assert.equal(actual.state, 'offline');
      else if (facts.currentObserved && !facts.untracked && facts.modified === undefined) assert.equal(actual.state, 'unknown');
      else if (!facts.currentObserved) assert.equal(actual.state, facts.samePathOpen ? 'reattach_ready' : 'closed');
      assert.deepEqual(documentStatus({ ...facts, ...{ size: next() * 1000, mtime: iso(i) } }), actual);
    }
  }
});

test('list projection uses current missing modified as unknown, with offline priority', t => {
  const f = fixture(t); f.observe([document()]); const resource = f.create();
  const unknown = document(); delete unknown.modified;
  f.observe([unknown], 1); assert.equal(f.status(resource.resourceId).state, 'unknown');
  f.offline(); assert.equal(f.status(resource.resourceId).state, 'offline');
});

test('versions HTTP route enforces session/project authorization and exclusive descending pagination', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-lineage-http-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000',
    accounts: ['owner', 'outsider'].map(name => ({ principalId: name, accountName: name, displayName: name, credentialHash: credentialHash('test-only') })),
    piFactory: { history: () => [], open: async () => { throw Error('History must not dispatch'); } } });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000', designWorkflows: true });
  t.after(async () => { await http.close(); rmSync(directory, { recursive: true, force: true }); });
  const login = service.auth.login('owner', 'test-only'), outsider = service.auth.login('outsider', 'test-only');
  const project = service.createProject(service.auth.authenticate('aimo_session=' + login.sessionId, undefined), 'Lineage');
  const resource: ProjectResource = { resourceId: 'file:test', projectId: project.projectId, kind: 'file', title: 'model', revision: 0, location: { deviceId: 'device', path }, createdAt: iso(0), updatedAt: iso(0) };
  service.store.put('design_resource', resource.resourceId, resource);
  for (let i = 1; i <= 55; i++) observeDocumentDiscovery(service.store, 'device', discovery([document(1, path, false, i)], i), iso(i));
  service.store.put('design_resource', 'not-file', { ...resource, resourceId: 'not-file', kind: 'external', location: undefined });
  await http.listen(0); const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const url = 'http://127.0.0.1:' + address.port + '/api/v1/design-resources/';
  const request = (suffix: string, sessionId = login.sessionId) => fetch(url + suffix, { headers: { Cookie: 'aimo_session=' + sessionId } });
  assert.equal((await request('file:test/versions', outsider.sessionId)).status, 403);
  assert.equal((await request('not-file/versions')).status, 404);
  assert.equal((await request('file:test/versions?cursor=bad')).status, 400);
  assert.equal((await request('file:test/versions?cursor=3&cursor=4')).status, 400);
  const response = await request('file:test/versions'); assert.equal(response.status, 200);
  const first = await response.json() as DesignDocumentVersionPage; assertContract('DesignDocumentVersionPage', first);
  assert.deepEqual(first.versions.map(version => version.seq), Array.from({ length: 50 }, (_, i) => 55 - i));
  assert.equal(first.nextCursor, '6');
  const second = await (await request('file:test/versions?cursor=' + first.nextCursor)).json() as DesignDocumentVersionPage;
  assert.deepEqual(second.versions.map(version => version.seq), [5, 4, 3, 2, 1]); assert.equal(second.nextCursor, undefined);
});

test('review M3: an AiMo write already covered by an unchanged observation cannot claim a later manual save', t => {
  const f = fixture(t); f.observe([document(1, path, false)]); const resource = f.create();
  f.store.put('execution', 'old-write', { submit: { projectId: 'project', runId: 'run', executionId: 'old-write', target: target(1), operationOrCode: { kind: 'operation', name: 'save_document' } }, finishedAt: iso(1), snapshot: { outcome: 'succeeded', dispatchState: 'terminal' } });
  f.observe([document(1, path, false)], 2); // unchanged metadata after the write
  f.observe([document(1, path, true)], 3); f.observe([document(1, path, false, 20)], 4);
  const version = f.graph.listDocumentVersions(actor, resource.resourceId).versions[0]!;
  assert.equal(version.source, 'manual'); assert.equal(version.executionId, undefined);
});

test('review M2: a closed document keeps its last working copy in the status projection', t => {
  const f = fixture(t); f.observe([document(1, path, true)]); const resource = f.create();
  f.observe([], 1);
  const status = f.status(resource.resourceId);
  assert.equal(status.state, 'closed'); assert.equal(status.lastSessionModified, true); assert.deepEqual(status.lastLiveDocument, identity(1));
  assertContract('DesignDocumentStatus', status);
  f.observe([document(2, path, false)], 2);
  assert.deepEqual(f.status(resource.resourceId), { state: 'reattach_ready', lastSessionModified: true, lastLiveDocument: identity(1) });
});

test('review5 High: a pinned recovery object does not move when a same-id copy updates the watch', t => {
  const f = fixture(t), copyPath = 'D:\\project\\copy.3dm';
  f.observe([document(1, path, true)]); const original = f.create();
  // The same host document identity now reports another path (a GH copy sharing its DocumentID would do this).
  f.observe([document(1, copyPath, false)], 1);
  const moved = trackedDocument(f.store, 'project', target(1));
  assert.notEqual(moved?.resource.resourceId, original.resourceId, 'the mutable watch follows the latest path');
  const pinned = trackedDocument(f.store, 'project', target(1), original.resourceId)!;
  assert.equal(pinned.resource.resourceId, original.resourceId); assert.equal(pinned.path, path);
  assert.equal(trackedDocument(f.store, 'project', target(1), ''), undefined, 'an unpinned recovery never falls back to the watch');
});

test('review5 Medium: unsaved-change evidence comes only from the requested working copy', t => {
  const f = fixture(t);
  f.observe([document(1, path, true)]); const resource = f.create();
  f.observe([], 1); // copy 1 closes with unsaved changes
  f.graph.attachWorkingCopy(actor, 'project', resource.resourceId, (f.observe([document(2, path, false)], 2), identity(2)));
  f.observe([], 3); // copy 2 closes cleanly and becomes the previous copy
  assert.equal(trackedDocument(f.store, 'project', target(2))?.lastSessionModified, false);
  assert.equal(trackedDocument(f.store, 'project', target(1), resource.resourceId)?.lastSessionModified, undefined, 'copy 2 must not speak for copy 1');
});
