// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasDocumentAction, CanvasDocumentActionReceipt } from '@aimo/contracts/web';
import { DocumentActionJournal } from '../src/design-canvas/document-action-journal.js';

const request: CanvasDocumentAction = { clientRequestId: 'first', action: 'snapshot', name: 'snapshot.gh', target: { kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: '22222222-2222-4222-8222-222222222222', targetGeneration: 3 } };
const storage = () => { const values = new Map<string, string>(); return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } }; };

test('document request and origin survive reload; a new local ID cannot duplicate an unresolved action', () => {
  const disk = storage(), first = new DocumentActionJournal('owner.project', disk);
  first.begin(request, 'area-a');
  const restored = new DocumentActionJournal('owner.project', disk);
  const retry = restored.begin({ ...request, clientRequestId: 'after-reload' }, 'area-b');
  assert.deepEqual(retry, { areaId: 'area-a', attempts: 2, request });
  retry.request.name = 'mutated'; assert.equal(restored.list()[0]!.request.name, 'snapshot.gh');
  assert.equal(new DocumentActionJournal('other.project', disk).list().length, 0);
  assert.throws(() => restored.begin({ ...request, name: 'different.gh' }, 'area-a'), /输入已改变/);
  restored.complete('first'); assert.equal(new DocumentActionJournal('owner.project', disk).list().length, 0);
  assert.equal(restored.begin({ ...request, clientRequestId: 'explicit-new' }, 'area-b').request.clientRequestId, 'explicit-new');
});

test('storage failures never lose an unconfirmed identity or allow an unrecorded dispatch', () => {
  const disk = storage(), journal = new DocumentActionJournal('key', disk);
  journal.begin(request, 'a');
  const write = disk.setItem; disk.setItem = () => { throw Error('quota'); };
  assert.throws(() => journal.complete('first'), /恢复记录未能清除/);
  assert.equal(journal.list().length, 1);
  assert.throws(() => journal.begin({ ...request, clientRequestId: 'different', name: 'different.gh' }, 'a'), /尚未发送/);
  assert.equal(journal.list().length, 1);
  disk.setItem = write;
  disk.setItem('broken', 'not-json');
  assert.throws(() => new DocumentActionJournal('broken', disk).begin(request), /恢复记录/);
});

test('a confirmed exact open is recorded by request identity, whichever path confirmed it, until its version is bound', () => {
  const disk = storage(), journal = new DocumentActionJournal('owner.project', disk);
  const host = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Grasshopper', scope: 'Host' } as const;
  const opened = { ...request.target, documentId: '44444444-4444-4444-8444-444444444444', targetGeneration: 1 };
  const exact: CanvasDocumentAction = { clientRequestId: 'exact-1', action: 'open_exact', target: host, moduleRef: { moduleId: 'module', version: 2 } };
  journal.begin(exact, 'area-a');
  // A task-panel retry of the same request after a reload confirms it through a fresh journal.
  const restored = new DocumentActionJournal('owner.project', disk);
  restored.begin(exact, 'area-a');
  restored.complete('exact-1', { action: 'open_exact', executionId: 'open-execution', target: opened, artifactRefs: [] } as unknown as CanvasDocumentActionReceipt);
  assert.equal(restored.list().length, 0);
  const records = new DocumentActionJournal('owner.project', disk).exactOpens();
  assert.deepEqual(records.map(value => [value.clientRequestId, value.moduleRef, value.executionId, value.target]), [['exact-1', { moduleId: 'module', version: 2 }, 'open-execution', opened]]);
  // Other actions and receipts without a new document identity are never recorded as opens.
  restored.begin(request, 'area-a'); restored.complete('first', { action: 'snapshot', executionId: 'snap', artifactRefs: [] } as unknown as CanvasDocumentActionReceipt);
  restored.begin({ ...exact, clientRequestId: 'exact-2', moduleRef: { moduleId: 'module', version: 3 } }); restored.complete('exact-2', { action: 'open_exact', executionId: 'x', artifactRefs: [] } as unknown as CanvasDocumentActionReceipt);
  assert.equal(restored.exactOpens().length, 1);
  restored.forgetExactOpens({ moduleId: 'module', version: 2 });
  assert.equal(new DocumentActionJournal('owner.project', disk).exactOpens().length, 0);
});

test('an exact open whose record cannot be saved keeps its request identity for a retry', () => {
  const disk = storage(), journal = new DocumentActionJournal('key', disk);
  const exact: CanvasDocumentAction = { clientRequestId: 'exact', action: 'open_exact', target: { kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Grasshopper', scope: 'Host' }, moduleRef: { moduleId: 'module', version: 1 } };
  journal.begin(exact);
  const write = disk.setItem; disk.setItem = () => { throw Error('quota'); };
  assert.throws(() => journal.complete('exact', { action: 'open_exact', executionId: 'open', target: request.target, artifactRefs: [] } as unknown as CanvasDocumentActionReceipt), /打开记录未能保存/);
  disk.setItem = write;
  assert.equal(journal.list().length, 1);
  disk.setItem('key.exact-opens', '[{"clientRequestId":"bad"}]');
  assert.deepEqual(new DocumentActionJournal('key', disk).exactOpens(), []);
});

test('a view capture keeps where its image goes across a reload; an unreadable position is not guessed', () => {
  const disk = storage(), capture: CanvasDocumentAction = { clientRequestId: 'capture', action: 'view_capture', labelSelection: true, target: { ...request.target, targetKind: 'Rhino', scope: 'RhinoDocument' } as CanvasDocumentAction['target'] };
  new DocumentActionJournal('k', disk).begin(capture, 'area', { x: 12, y: -4 });
  assert.deepEqual(new DocumentActionJournal('k', disk).list()[0]!.placement, { x: 12, y: -4 });
  disk.setItem('k', JSON.stringify([{ areaId: 'area', attempts: 1, placement: { x: 'left', y: 0 }, request: capture }]));
  assert.throws(() => new DocumentActionJournal('k', disk).begin(capture, 'area'), /无法读取/);
});
