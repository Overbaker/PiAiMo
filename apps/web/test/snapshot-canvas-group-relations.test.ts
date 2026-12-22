// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { assertContract, type AuthSession, type CanvasTaskArea, type CanvasTaskAreaUpdate, type CanvasPlacement, type CanvasVisualAction, type DesignGraphRelation, type DesignGraphRelationUpdate, type DesignResource } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { historyFor, recordCanvasEdit, stepCanvasHistory } from '../src/design-canvas/canvas-history.js';
import { relationContents, ungroupWithRelations } from '../src/design-canvas/group-relations.js';
import { projectResourceRelations } from '../src/design-canvas/resource-relations.js';
import { collapsedOwners, retargetEdges } from '../src/design-canvas/container-nodes.js';

const timestamp = '2026-10-08T00:00:00Z';
const card = (placementId: string, resourceId: string, parentPlacementId?: string): CanvasPlacement => ({ placementId, resourceRef: { kind: 'artifact', resourceId, version: 1 }, position: { x: 24, y: 48 }, width: 340, height: 250, collapsed: false, locked: false, ...(parentPlacementId ? { parentPlacementId } : {}) });
const group = (placementId: string, resourceId: string): CanvasPlacement => ({ ...card(placementId, resourceId), resourceRef: { kind: 'group', resourceId, label: '方案组' }, width: 748, height: 322, collapsed: true });
const relation = (relationId: string, sourceResourceId: string, targetResourceId: string): DesignGraphRelation => ({ relationId, projectId: 'project', kind: 'references', sourceResourceId, targetResourceId, purpose: 'constraint', provenance: 'user', note: '保留分组的设计约束', owner: 'user', revision: 2, createdAt: timestamp, updatedAt: timestamp });
const area = (): CanvasTaskArea => ({ areaId: 'area', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: '画布', placements: [group('g', 'logical-g'), card('a', 'artifact-a', 'g'), card('b', 'artifact-b', 'g'), group('h', 'logical-h'), card('c', 'artifact-c', 'h'), card('d', 'artifact-d', 'h'), card('loose', 'artifact-loose')], workflowRefs: [], discussionRefs: ['conversation'], runRefs: [], adoptedRefs: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: timestamp, updatedAt: timestamp });

test('group endpoints use their group resource reference through collapse, expansion and renaming', () => {
  const links = [relation('card-group', 'loose-resource', 'logical-g'), relation('group-group', 'logical-g', 'logical-h')];
  const resources = [{ resourceId: 'loose-resource', artifactRef: { artifactId: 'artifact-loose', version: 1 } }] as DesignResource[];
  fc.assert(fc.property(fc.boolean(), fc.boolean(), fc.string({ maxLength: 20 }), (collapsedG, collapsedH, label) => {
    const value = area(); value.placements[0]!.collapsed = collapsedG; value.placements[3]!.collapsed = collapsedH; value.placements[0]!.resourceRef.label = label;
    const projected = projectResourceRelations(resources, value.placements, links);
    assert.equal(projected.unmapped, 0);
    assert.deepEqual(projected.relations.map(link => [link.source.nodeId, link.target.nodeId]), [['loose', 'g'], ['g', 'h']]);
    const drawn = retargetEdges(projected.relations.map(link => ({ id: link.relationId, source: link.source.nodeId, target: link.target.nodeId })), collapsedOwners(value.placements));
    assert.deepEqual(drawn.map(link => [link.id, link.source, link.target]), [['card-group', 'loose', 'g'], ['group-group', 'g', 'h']]);
  }), { seed: 20261008, numRuns: 100 });
});

function harness() {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' } } as AuthSession;
  const controller = new DesignCanvasController(api, 'project', 'board');
  let savedArea = area(), failSave = false;
  const resources: DesignResource[] = [], links = [relation('card-group', 'loose-resource', 'logical-g'), relation('group-group', 'logical-g', 'logical-h'), relation('unrelated', 'other-a', 'other-b')];
  const actions: CanvasVisualAction[] = [], registrations: unknown[] = [];
  api.request = async <T>(operation: string, options?: { body?: unknown }): Promise<T> => {
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', revision: 0, cards: [], annotations: [] } as T;
    if (operation === 'updateCanvasTaskArea') {
      if (failSave) { failSave = false; throw Error('area save failed'); }
      const { expectedRevision: _area, expectedBoardRevision: _board, ...fields } = options!.body as CanvasTaskAreaUpdate;
      savedArea = { ...savedArea, ...fields, revision: savedArea.revision + 1 }; assertContract('CanvasTaskArea', savedArea); return structuredClone(savedArea) as T;
    }
    if (operation === 'removeDesignGraphRelation') { const body = options!.body as { relationId: string; expectedRevision: number }; const index = links.findIndex(value => value.relationId === body.relationId); assert.equal(links[index]!.revision, body.expectedRevision); links.splice(index, 1); return { resources, relations: structuredClone(links) } as T; }
    if (operation === 'updateDesignGraphRelation') {
      const body = options!.body as DesignGraphRelationUpdate; assertContract('DesignGraphRelationUpdate', body);
      const value: DesignGraphRelation = { ...body, relationId: body.relationId!, projectId: 'project', owner: 'user', revision: 0, createdAt: timestamp, updatedAt: timestamp };
      links.push(value); return structuredClone(value) as T;
    }
    if (operation === 'createDesignResource') { registrations.push(options!.body); const body = options!.body as DesignResource; const resource = { ...body, projectId: 'project', revision: 0, createdAt: timestamp, updatedAt: timestamp }; resources.push(resource); return resource as T; }
    if (operation === 'getWorkingSet') return { conversationId: 'conversation', revision: 0, routingMode: 'auto', entries: [] } as T;
    if (operation === 'getCanvasTaskArea') return structuredClone(savedArea) as T;
    if (operation === 'submitCanvasVisualAction') { actions.push(options!.body as CanvasVisualAction); return { area: savedArea, receipt: { runId: 'run', conversationId: 'conversation' } } as T; }
    if (operation === 'listCanvasTaskAreas') return { areas: [savedArea] } as T;
    if (operation === 'listArtifacts') return { artifacts: [] } as T;
    if (operation === 'getDesignResourceGraph') return { resources, relations: structuredClone(links) } as T;
    throw Error(`unexpected ${operation}`);
  };
  controller.state.areas = [savedArea]; controller.state.graphRelations = structuredClone(links); controller.selectArea('area');
  return { controller, links, registrations, actions, failNextSave: () => { failSave = true; }, savedArea: () => savedArea };
}

test('ungroup removes only its attached links in one undo step; undo and redo preserve link ids and intent', async () => {
  const h = harness(), original = structuredClone(h.links);
  try {
    const edit = ungroupWithRelations(h.controller.active!, 'g', h.controller.state.graphRelations);
    await recordCanvasEdit(h.controller, 'area', '解除分组', edit);
    assert.deepEqual(h.links.map(link => link.relationId), ['unrelated']);
    assert.equal(h.controller.active!.placements.some(value => value.placementId === 'g'), false);
    await stepCanvasHistory(h.controller, 'area', 'undo');
    assert.equal(h.controller.active!.placements[0]!.placementId, 'g');
    assert.deepEqual(h.links.map(relationContents).sort(), original.map(relationContents).sort());
    await stepCanvasHistory(h.controller, 'area', 'redo');
    assert.deepEqual(h.links.map(link => link.relationId), ['unrelated']);
  } finally { h.controller.dispose(); }
});

test('a failed area save restores deleted links and does not leave an undo entry', async () => {
  const h = harness(), original = structuredClone(h.links);
  try {
    h.failNextSave();
    await assert.rejects(recordCanvasEdit(h.controller, 'area', '解除分组', ungroupWithRelations(h.controller.active!, 'g', h.controller.state.graphRelations)), /area save failed/);
    assert.deepEqual(h.links.map(relationContents).sort(), original.map(relationContents).sort());
    assert.equal(h.savedArea().placements[0]!.placementId, 'g');
    assert.equal(h.controller.active!.placements[0]!.placementId, 'g');
    assert.equal(historyFor(h.controller).peek('area', 'undo'), undefined);
  } finally { h.controller.dispose(); }
});

test('undo waits until the group and all its link changes have saved', async () => {
  const h = harness();
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const apply = h.controller.applyRelationEdit.bind(h.controller);
  h.controller.applyRelationEdit = async (edit, direction) => { await gate; await apply(edit, direction); };
  try {
    const saving = recordCanvasEdit(h.controller, 'area', '解除分组', ungroupWithRelations(h.controller.active!, 'g', h.controller.state.graphRelations));
    assert.equal(historyFor(h.controller).busy, true);
    assert.equal(await stepCanvasHistory(h.controller, 'area', 'undo'), undefined);
    release(); await saving;
    assert.equal(historyFor(h.controller).busy, false);
    await stepCanvasHistory(h.controller, 'area', 'undo');
    assert.equal(h.links.length, 3); assert.equal(h.controller.active!.placements[0]!.placementId, 'g');
  } finally { release(); h.controller.dispose(); }
});

test('undo refuses a relation changed by another editor without removing its current contents', async () => {
  const h = harness();
  try {
    const edit = ungroupWithRelations(h.controller.active!, 'g', h.controller.state.graphRelations);
    h.controller.state.graphRelations[0]!.note = '另一个人的修改';
    await assert.rejects(recordCanvasEdit(h.controller, 'area', '解除分组', edit), /连线已被修改/);
    assert.equal(h.links.length, 3); assert.equal(h.controller.active!.placements[0]!.placementId, 'g');
  } finally { h.controller.dispose(); }
});

test('group registration retains the group reference and only members enter a linked group RunIntent', async t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
  t.after(() => { if (old) Object.defineProperty(globalThis, 'localStorage', old); else Reflect.deleteProperty(globalThis, 'localStorage'); });
  const h = harness();
  try {
    const groupCard = h.controller.active!.placements[0]!, ref = structuredClone(groupCard.resourceRef);
    await h.controller.ensureGroupResource(groupCard); await h.controller.ensureGroupResource(groupCard);
    assert.deepEqual(h.registrations, [{ resourceId: 'logical-g', kind: 'external', title: '方案组' }]);
    assert.deepEqual(groupCard.resourceRef, ref); assert.equal(groupCard.resourceRef.kind, 'group');
    await h.controller.reference('g'); await h.controller.submit('使用已经连线的方案组');
    assert.deepEqual(h.actions[0]!.intent.inputArtifactRefs, [{ artifactId: 'artifact-a', version: 1 }, { artifactId: 'artifact-b', version: 1 }]);
    assert.equal(h.actions[0]!.intent.inputResourceIds?.includes('logical-g') ?? false, false);
    assert.equal(h.controller.state.graphRelations.find(value => value.relationId === 'group-group')!.sourceResourceId, 'logical-g');
  } finally { h.controller.dispose(); }
});
