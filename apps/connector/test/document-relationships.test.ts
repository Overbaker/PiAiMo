// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { documentRelationships } from '../src/document-relationships.js';
import { observedTarget } from '../src/reports.js';
import type { ExecutionSubmit } from '@aimo/contracts/executor';
const host = '11111111-1111-4111-8111-111111111111';
const rhino = '22222222-2222-4222-8222-222222222222';
const gh = '33333333-3333-4333-8333-333333333333';
const instances = (parent: string | undefined, source = 'native') => [
  { Kind: 'Rhino', State: 'Ready', HostInstanceId: host, Documents: [{ DocumentId: rhino }] },
  { Kind: 'Grasshopper', State: 'Ready', HostInstanceId: host, Documents: [{ DocumentId: gh, AssociatedRhinoDocumentId: parent, AssociationSource: source }] },
];
test('only explicit same-process, open-document association evidence is exposed', () => {
  const now = new Date().toISOString();
  assert.deepEqual(documentRelationships(instances(rhino), now), [{ hostInstanceId: host, rhinoDocumentId: rhino, ghDocumentId: gh, source: 'native', observedAt: now }]);
  assert.equal(documentRelationships(instances(undefined), now).length, 0);
  assert.equal(documentRelationships(instances(gh), now).length, 0);
  assert.equal(documentRelationships(instances(rhino, 'guessed'), now).length, 0);
  const otherProcess = instances(rhino); otherProcess[0]!.HostInstanceId = gh;
  assert.equal(documentRelationships(otherProcess, now).length, 0);
});

test('successful GH reports must verify the frozen Rhino destination', () => {
  const submit = { target: { kind: 'host_selector', deviceId: 'device', hostInstanceId: host, targetKind: 'Grasshopper', scope: 'GhDocument', documentId: gh, rhinoDocumentId: rhino } } as ExecutionSubmit;
  assert.throws(() => observedTarget(submit, { Success: true, TargetInfo: { DocumentId: gh, RhinoDocumentId: gh } }), /exact frozen Rhino/);
  assert.throws(() => observedTarget(submit, { Success: true, TargetInfo: { DocumentId: gh } }), /exact frozen Rhino/);
  assert.ok(observedTarget(submit, { Success: true, TargetInfo: { DocumentId: gh, RhinoDocumentId: rhino } }));
});
