// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { DesignGraphRelation, TargetAddress, TargetList } from '@aimo/contracts/web';
import { fileReadText, observedText, openTargetFor, staleIntentLinks, type PathResource } from '../src/design-canvas/path-resource.js';
import { documentHostPresentation } from '../src/design-canvas/document-host-adapters.js';

const hostId = '11111111-1111-4111-8111-111111111111', otherHost = '44444444-4444-4444-8444-444444444444';
const ghHost = (hostInstanceId = hostId): TargetAddress => ({ kind: 'host_selector', deviceId: 'device-a', hostInstanceId, targetKind: 'Grasshopper', scope: 'Host' });
const ghDoc: TargetAddress = { kind: 'host_selector', deviceId: 'device-a', hostInstanceId: hostId, targetKind: 'Grasshopper', scope: 'GhDocument', documentId: '33333333-3333-4333-8333-333333333333' };
const rhinoHost: TargetAddress = { kind: 'host_selector', deviceId: 'device-a', hostInstanceId: hostId, targetKind: 'Rhino', scope: 'Host' };
const list = (...targets: TargetAddress[]): TargetList => ({ deviceId: 'device-a', observedAt: null, completeness: 'complete', targets: targets.map(target => ({ target, availability: 'Ready', displayName: 'x', observation: { state: 'available', observedAt: null } })) } as unknown as TargetList);
const resource = (path: string, hostInstanceId?: string): PathResource => ({
  resourceId: 'r', projectId: 'p', kind: 'file', title: 't', revision: 0, createdAt: '', updatedAt: '', location: { deviceId: 'device-a', path },
  ...(hostInstanceId ? { liveDocument: { deviceId: 'device-a', hostInstanceId, targetKind: 'Grasshopper', documentId: ghDoc.kind === 'host_selector' && 'documentId' in ghDoc ? ghDoc.documentId : '' } } : {}),
} as unknown as PathResource);

test('a GH path opens on an open definition when there is one, else on the Grasshopper host itself', () => {
  assert.deepEqual(openTargetFor(resource('C:\\p\\a.gh'), list(ghHost(), ghDoc)), ghDoc);
  assert.deepEqual(openTargetFor(resource('C:\\p\\a.gh'), list(ghHost())), ghHost(), 'no open definition: the Host target enables 从路径打开');
  assert.deepEqual(openTargetFor(resource('C:\\p\\a.ghx', otherHost), list(ghHost(), ghHost(otherHost))), ghHost(otherHost), 'prefers the host the path came from');
  assert.equal(openTargetFor(resource('C:\\p\\a.gh'), list(rhinoHost)), undefined, 'a Rhino host cannot open a GH definition');
  assert.equal(openTargetFor(resource('C:\\p\\a.3dm'), list(rhinoHost)), undefined, 'Rhino still needs an open document target');
});

test('Rhino documents advertise the export_snapshot presentation', () => {
  assert.equal(documentHostPresentation({ ...rhinoHost, scope: 'RhinoDocument', documentId: ghDoc.kind === 'host_selector' && 'documentId' in ghDoc ? ghDoc.documentId : '' } as TargetAddress)?.snapshot, 'export_snapshot');
});

test('8.6 open from path: a different hash is a new version with stale links, an equal hash or a missing read changes nothing', () => {
  const v1 = { size: 10, mtime: '2026-09-25T00:00:00.000Z', sha256: 'sha256:' + 'a'.repeat(64) }, v2 = { size: 12, mtime: '2026-09-25T01:00:00.000Z', sha256: 'sha256:' + 'b'.repeat(64) };
  const changed = fileReadText({ resourceId: 'r', read: v2, prior: v1, changed: true });
  assert.equal(changed.changed, true);
  assert.match(changed.text, /新版本 sha256 bbbbbbbbbbbb（此前 aaaaaaaaaaaa）；此文件的意图连线已标为待更新/);
  assert.deepEqual(fileReadText({ resourceId: 'r', read: { ...v1, mtime: v2.mtime }, prior: v1, changed: false }), { changed: false, text: '宿主读取的文件与已观测版本相同（sha256 aaaaaaaaaaaa），版本未变。' });
  assert.match(fileReadText(undefined).text, /未回报读取的文件哈希/);
  assert.equal(fileReadText({ resourceId: 'r', read: v1, changed: true }).changed, true, 'a first read records the first version');
  const observed = { ...resource('C:\\p\\a.gh'), observedVersion: v2, observedEvidence: 'execution' } as PathResource;
  assert.match(observedText(observed), /^派发时读取的版本 · sha256 bbbbbbbbbbbb · 12 字节/);
  const link = (id: string, patch: object) => ({ relationId: id, kind: 'references', purpose: 'reference', sourceResourceId: 'r', targetResourceId: 'x', ...patch }) as unknown as DesignGraphRelation;
  assert.deepEqual(staleIntentLinks('r', [link('stale', { stale: true }), link('fresh', {}), link('other', { stale: true, sourceResourceId: 'y' }), { ...link('plain', { stale: true }), purpose: undefined } as DesignGraphRelation]).map(value => value.relationId), ['stale']);
});
