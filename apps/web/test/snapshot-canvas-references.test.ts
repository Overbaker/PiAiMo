// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import type { AuthSession, BoardCard, CanvasPlacement, CanvasTaskArea, CanvasVisualAction, CanvasTaskAreaUpdate, DesignResource, CanvasDocumentActionReceipt } from '@aimo/contracts/web';
import { assertContract } from '@aimo/contracts/web';
import { ApiClient } from '../src/api.js';
import { DesignCanvasController } from '../src/design-canvas/controller.js';
import { expandGroupReferences, expandReferenceSelection, inputKey, orderReferenceCards, partitionReferenceSelection, referenceChips, removeGroupReferences, selectedReferenceIds, uniqueReferences, type ReferenceGroup } from '../src/design-canvas/reference-selection.js';
import { applySelectChanges } from '../src/design-canvas/selection.js';
import { resolveCanvasShortcut } from '../src/design-canvas/keyboard-shortcuts.js';

const placement = (id: string, parent?: string, artifact = id): CanvasPlacement => ({ placementId: id, resourceRef: { kind: 'artifact', resourceId: artifact, version: 1, label: id }, position: { x: 20, y: 60 }, width: 340, height: 250, collapsed: false, locked: false, ...(parent ? { parentPlacementId: parent } : {}) });
const group = (id: string): CanvasPlacement => ({ ...placement(id), resourceRef: { kind: 'group', resourceId: id, label: id === 'g1' ? '组甲' : '组乙' }, collapsed: true });
const reference = (value: CanvasPlacement): BoardCard => ({ cardId: value.placementId, artifactRef: { artifactId: value.resourceRef.resourceId, version: value.resourceRef.version ?? 1 }, pageId: value.resourceRef.pageId ?? 'page-1', position: value.position, width: value.width, height: value.height, rotation: 0 });
const fixture = (): CanvasTaskArea => ({ areaId: 'area', projectId: 'project', boardId: 'board', revision: 0, boardRevision: 0, title: '画布', viewport: { x: 0, y: 0, zoom: 1 }, workflowRefs: [], discussionRefs: ['conversation'], runRefs: [], adoptedRefs: [], collapsed: false, createdAt: '2026-10-08T00:00:00Z', updatedAt: '2026-10-08T00:00:00Z', draft: { intent: '', references: [] }, placements: [group('g1'), placement('a', 'g1'), placement('b', 'g1'), group('g2'), placement('c', 'g2', 'b'), placement('d', 'g2'), placement('loose'), placement('copy', undefined, 'a')] });

test('multi-select gestures reference the ordered selection and leave an unselected click independent', () => {
  const chosen = applySelectChanges(['b'], [{ type: 'select', id: 'a', selected: true }]);
  assert.deepEqual(selectedReferenceIds(chosen, 'a'), ['b', 'a']);
  assert.deepEqual(selectedReferenceIds(chosen, 'loose'), ['loose']);
  assert.deepEqual(expandReferenceSelection(fixture().placements, ['loose', 'g2', 'a', 'g1']).map(value => value.placementId), ['loose', 'c', 'd', 'a', 'b']);
  assert.deepEqual(resolveCanvasShortcut({ key: 'a', ctrlKey: true }, false), { kind: 'select-all' });
  assert.deepEqual(resolveCanvasShortcut({ key: 'c', altKey: true }, true), { kind: 'reference' });
  assert.deepEqual(partitionReferenceSelection([placement('local-promoted')], ['local-promoted', 'local-unsynced']), { placed: ['local-promoted'], local: ['local-unsynced'] });
  const area = fixture(), local = placement('local-promoted');
  area.placements.push(local);
  const promoted = [reference(area.placements[1]!), reference(area.placements[2]!), reference(local)];
  assert.deepEqual(orderReferenceCards(area.placements, promoted, ['local-promoted', 'g1'], reference).map(card => card.cardId), ['local-promoted', 'a', 'b']);
});

test('group chips deduplicate shared artifacts and remove only the inputs no other group uses', () => {
  const area = fixture(), cards = expandReferenceSelection(area.placements, ['g1', 'loose', 'g2', 'copy']).map(reference);
  area.draft.references = uniqueReferences(cards);
  assert.deepEqual(area.draft.references.map(card => card.artifactRef.artifactId), ['a', 'b', 'loose', 'd']);
  const groups: ReferenceGroup[] = [
    { groupId: 'g1', memberIds: ['a', 'b'], referenceKeys: cards.slice(0, 2).map(inputKey) },
    { groupId: 'g2', memberIds: ['c', 'd'], referenceKeys: cards.slice(3, 5).map(inputKey) },
  ];
  assert.deepEqual(referenceChips(area, groups).map(chip => chip.kind === 'group' ? chip.label : chip.card.cardId), ['组甲 · 2 张', 'loose', '组乙 · 2 张']);
  assert.deepEqual(expandGroupReferences(area, groups, reference).map(card => card.artifactRef.artifactId), ['a', 'b', 'loose', 'd']);
  area.draft.references = removeGroupReferences(area.draft.references, groups[0]!, [groups[1]!]);
  assert.deepEqual(area.draft.references.map(card => card.artifactRef.artifactId), ['b', 'loose', 'd']);
  area.draft.references = removeGroupReferences(area.draft.references, groups[1]!, []);
  assert.deepEqual(area.draft.references.map(card => card.cardId), ['loose']);
});

test('submission expands current group membership and page versions while preserving loose inputs', () => {
  const area = fixture(); area.draft.references = [reference(area.placements[1]!), reference(area.placements[2]!), reference(area.placements[6]!)];
  const groups: ReferenceGroup[] = [{ groupId: 'g1', memberIds: ['a', 'b'], referenceKeys: area.draft.references.slice(0, 2).map(inputKey) }];
  area.placements = area.placements.filter(value => value.placementId !== 'b');
  area.placements[1]!.resourceRef = { ...area.placements[1]!.resourceRef, version: 2, pageId: 'page-3' };
  area.placements.push(placement('new', 'g1'));
  const expanded = expandGroupReferences(area, groups, reference);
  assert.deepEqual(expanded.map(card => [card.cardId, card.artifactRef.version, card.pageId]), [['a', 2, 'page-3'], ['new', 1, 'page-1'], ['loose', 1, 'page-1']]);
});

test('deduplication is idempotent and keeps the first version/page occurrence', () => {
  fc.assert(fc.property(fc.array(fc.record({ artifact: fc.integer({ min: 0, max: 8 }), version: fc.integer({ min: 1, max: 3 }), page: fc.integer({ min: 1, max: 4 }) }), { maxLength: 60 }), values => {
    const cards = values.map((value, index) => ({ ...reference(placement(String(index))), artifactRef: { artifactId: String(value.artifact), version: value.version }, pageId: `page-${value.page}` }));
    const unique = uniqueReferences(cards);
    assert.equal(unique.length, new Set(cards.map(inputKey)).size);
    assert.deepEqual(uniqueReferences(unique), unique);
    for (const card of unique) assert.equal(cards.find(value => inputKey(value) === inputKey(card)), card);
  }), { seed: 20261008, numRuns: 100 });
});

test('a group containing duplicate live-document cards captures one frozen snapshot and ignores repeated references', async () => {
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' } } as AuthSession;
  const controller = new DesignCanvasController(api, 'project', 'board');
  let area = fixture(), snapshots = 0;
  const target = { kind: 'host_selector' as const, deviceId: 'device', hostInstanceId: '00000000-0000-4000-8000-000000000001', targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, documentId: '00000000-0000-4000-8000-000000000002' };
  area.placements = area.placements.map(value => ['a', 'b'].includes(value.placementId) ? { ...value, resourceRef: { kind: 'document', resourceId: value.placementId, target, label: '设计文档' } } : value);
  api.request = async <T>(operation: string, options?: { body?: unknown }): Promise<T> => {
    if (operation === 'getBoard') return { boardId: 'board', revision: 0 } as T;
    if (operation === 'updateCanvasTaskArea') { const { expectedRevision: _area, expectedBoardRevision: _board, ...fields } = options!.body as CanvasTaskAreaUpdate; area = { ...area, ...fields, revision: area.revision + 1 }; assertContract('CanvasTaskArea', area); return area as T; }
    throw Error(`unexpected ${operation}`);
  };
  controller.documentAction = async () => { snapshots++; return { action: 'snapshot', artifactRefs: [{ artifactId: 'snapshot', version: 1 }] } as CanvasDocumentActionReceipt; };
  try {
    controller.state.areas = [area]; controller.selectArea('area');
    await controller.reference('g1'); await controller.referenceMany(['g1', 'b']);
    assert.equal(snapshots, 1); assert.equal(controller.active!.draft.references.length, 1);
    assert.equal(referenceChips(controller.active!, controller.referenceGroups('area'))[0]!.kind, 'group');
    await controller.unreferenceGroup('g1'); assert.equal(controller.active!.draft.references.length, 0);
  } finally { controller.dispose(); }
});

test('controller saves a selection in one edit, restores group chips, expands RunIntent and removes a group', async () => {
  const values = new Map<string, string>(), old = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) } });
  const api = new ApiClient(); api.session = { principal: { principalId: 'owner' } } as AuthSession;
  let area = fixture(), saves = 0; const actions: CanvasVisualAction[] = [];
  api.request = async <T>(operation: string, options?: { body?: unknown }): Promise<T> => {
    if (operation === 'getBoard') return { boardId: 'board', projectId: 'project', revision: 0, cards: [], annotations: [] } as T;
    if (operation === 'updateCanvasTaskArea') { const { expectedRevision: _area, expectedBoardRevision: _board, ...fields } = options!.body as CanvasTaskAreaUpdate; saves++; area = { ...area, ...fields, revision: area.revision + 1 }; assertContract('CanvasTaskArea', area); return structuredClone(area) as T; }
    if (operation === 'getWorkingSet') return { conversationId: 'conversation', revision: 0, routingMode: 'auto', entries: [] } as T;
    if (operation === 'submitCanvasVisualAction') { const action = options!.body as CanvasVisualAction; assertContract('CanvasVisualAction', action); actions.push(action); return { area, receipt: { runId: 'run', conversationId: 'conversation' } } as T; }
    if (operation === 'listCanvasTaskAreas') return { areas: [area] } as T;
    if (operation === 'listArtifacts') return { artifacts: [] } as T;
    if (operation === 'getDesignResourceGraph') return { resources: [], relations: [] } as T;
    throw Error(`unexpected ${operation}`);
  };
  const controller = new DesignCanvasController(api, 'project', 'board');
  const restored = new DesignCanvasController(api, 'project', 'board');
  try {
    controller.state.areas = [area]; controller.selectArea('area');
    await controller.referenceMany(['loose', 'g1', 'copy']);
    assert.equal(saves, 1);
    assert.deepEqual(controller.active!.draft.references.map(card => card.cardId), ['loose', 'a', 'b']);
    restored.state.areas = [structuredClone(area)]; restored.selectArea('area');
    assert.deepEqual(referenceChips(restored.active!, restored.referenceGroups('area')).map(chip => chip.kind), ['card', 'group']);
    controller.state.areas[0]!.placements[1]!.resourceRef.version = 2;
    await controller.submit('比较方案');
    assert.equal(actions.length, 1);
    assert.deepEqual(actions[0]!.intent.inputArtifactRefs, [{ artifactId: 'loose', version: 1 }, { artifactId: 'a', version: 2 }, { artifactId: 'b', version: 1 }]);
    await controller.unreferenceGroup('g1');
    assert.deepEqual(controller.active!.draft.references, [], 'sent references are consumed');
    assert.equal(controller.referenceGroups('area').length, 0);
    controller.active!.placements.push(group('resource-group'), { ...placement('task-card', 'resource-group'), resourceRef: { kind: 'task', resourceId: 'task-run' } }, { ...placement('path-card', 'resource-group'), resourceRef: { kind: 'resource', resourceId: 'path-resource' } });
    controller.state.resources.push({ resourceId: 'task-resource', kind: 'task', runId: 'task-run', title: '任务' } as DesignResource);
    await controller.reference('resource-group');
    assert.equal(referenceChips(controller.active!, controller.referenceGroups('area')).length, 1);
    await controller.submit('结合任务和设备路径资料');
    assert.deepEqual(actions[1]!.intent.inputResourceIds, ['task-resource', 'path-resource']);
    assert.deepEqual(actions[1]!.intent.inputArtifactRefs, []);
    await controller.unreferenceGroup('resource-group');
    assert.equal(controller.referenceGroups('area').length, 0);
  } finally { controller.dispose(); restored.dispose(); Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: old }); }
});
