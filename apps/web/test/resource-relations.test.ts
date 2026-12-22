// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasPlacement, DesignGraphRelation, DesignResource } from '@aimo/contracts/web';
import { projectResourceRelations } from '../src/design-canvas/resource-relations.js';

const resource = (id: string, artifactId: string, version = 1): DesignResource => ({ resourceId: id, projectId: 'p', kind: 'artifact', title: id, revision: 0, artifactRef: { artifactId, version }, createdAt: '2026-09-21T00:00:00Z', updatedAt: '2026-09-21T00:00:00Z' });
const card = (id: string, resourceRef: CanvasPlacement['resourceRef']): CanvasPlacement => ({ placementId: id, resourceRef, position: { x: 0, y: 0 }, width: 320, height: 210, collapsed: false, locked: false });
const edge: DesignGraphRelation = { relationId: 'e', projectId: 'p', kind: 'derived_from', sourceResourceId: 'source', targetResourceId: 'result', owner: 'ledger', evidenceRef: 'execution', revision: 0, createdAt: '2026-09-21T00:00:00Z', updatedAt: '2026-09-21T00:00:00Z' };

test('root relations map exact resource wrappers and file versions without inventing endpoints', () => {
  const resources = [resource('source', 'input'), resource('result', 'output')];
  const placements = [card('a', { kind: 'artifact', resourceId: 'input', version: 1 }), card('b', { kind: 'resource', resourceId: 'result' })];
  assert.deepEqual(projectResourceRelations(resources, placements, [edge]), { relations: [{ relationId: 'e', kind: 'derived_from', source: { nodeId: 'a' }, target: { nodeId: 'b' } }], unmapped: 0 });
  assert.equal(projectResourceRelations(resources, [card('wrong', { kind: 'artifact', resourceId: 'input', version: 2 }), placements[1]!], [edge]).unmapped, 1);
  assert.equal(projectResourceRelations(resources, [...placements, card('duplicate', { kind: 'artifact', resourceId: 'input', version: 1 })], [edge]).unmapped, 1);
  assert.equal(projectResourceRelations([], placements, [edge]).unmapped, 1);
  assert.equal(projectResourceRelations(resources, placements, [{ ...edge, owner: 'user' }]).unmapped, 1);
});

test('an explicit resource placement is preferred over a duplicate display of its underlying file', () => {
  const resources = [resource('source', 'input'), resource('result', 'output')];
  const placements = [card('file', { kind: 'artifact', resourceId: 'input', version: 1 }), card('chosen', { kind: 'resource', resourceId: 'source' }), card('out', { kind: 'artifact', resourceId: 'output', version: 1 })];
  assert.equal(projectResourceRelations(resources, placements, [edge]).relations[0]!.source.nodeId, 'chosen');
});
