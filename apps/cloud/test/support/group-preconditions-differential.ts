// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { canonicalJson, type CanvasTaskArea } from '@aimo/contracts';
import { validateCanvasEdit, translate } from '../../src/canvas/agent-edits.js';
import { parseFastCanvasPlan } from '../../src/canvas/fast-planner.js';
import { placementGroupSelection, type LocalMember } from '../../../web/src/design-canvas/group-model.js';

export interface GroupCase { id: string; parents: Array<string | undefined>; locks: boolean[]; selected: string[]; localParent?: string; extra?: number }
export function groupingCases(): GroupCase[] {
  const cases: GroupCase[] = [];
  for (const a of [undefined, 'g', 'h']) for (const b of [undefined, 'g', 'h']) for (const la of [false, true]) for (const lb of [false, true]) {
    for (const selected of [['a', 'b'], ['b', 'a'], ['a'], ['a', 'missing'], ['missing', 'a', 'b'], ['a', 'a', 'b']]) cases.push({ id: 'matrix-' + cases.length, parents: [a, b], locks: [la, lb], selected });
  }
  for (const [id, parent, localParent, locked] of [['local-nested', 'g', 'g', false], ['local-mixed', undefined, 'g', false], ['local-stale-container', undefined, 'missing', false], ['local-locked', 'g', 'g', true]] as const) cases.push({ id, parents: [parent, undefined], locks: [locked, false], selected: ['a', 'draft-visible'], localParent });
  cases.push({ id: 'limit', parents: [undefined, undefined], locks: [false, false], selected: ['a', 'b'], extra: 1996 }, { id: 'limit-before-locked', parents: [undefined, undefined], locks: [true, false], selected: ['a', 'b'], extra: 1996 }, { id: 'limit-before-parent', parents: ['g', undefined], locks: [true, false], selected: ['a', 'b'], extra: 1996 });
  return cases;
}
export function observeGrouping(input: GroupCase) {
  const card = (id: string, parent?: string, locked = false) => ({ placementId: id, resourceRef: { kind: 'artifact' as const, resourceId: 'artifact-' + id, version: 1 }, position: { x: 100, y: 100 }, width: 340, height: 250, collapsed: false, locked, ...(parent ? { parentPlacementId: parent } : {}) });
  const area: CanvasTaskArea = { areaId: 'area', projectId: 'project', boardId: 'board', revision: 3, boardRevision: 3, title: 'Differential', workflowRefs: [], discussionRefs: [], runRefs: [], adoptedRefs: [], viewport: { x: 0, y: 0, zoom: 1 }, draft: { intent: '', references: [] }, collapsed: false, createdAt: '2026-10-21T00:00:00.000Z', updatedAt: '2026-10-21T00:00:00.000Z', placements: [
    ...['g', 'h'].map(id => ({ ...card(id), resourceRef: { kind: 'group' as const, resourceId: id, label: id } })), card('a', input.parents[0], input.locks[0]), card('b', input.parents[1], input.locks[1]), ...Array.from({ length: input.extra ?? 0 }, (_, i) => card('extra-' + i)),
  ] };
  const locals: LocalMember[] = input.localParent ? [{ id: 'draft-visible', draftId: 'draft', groupPlacementId: input.localParent, position: { x: 0, y: 0 }, width: 340, height: 250 }] : [];
  const operations = [{ op: 'group', targets: input.selected, title: 'Bundle' }];
  let server: unknown;
  try {
    const request = validateCanvasEdit({ action: 'edit', operations });
    const result = translate(area, request.operations!, 'run', input.id);
    server = { status: 'translated', digest: createHash('sha256').update(canonicalJson({ update: result.update, patch: result.patch, touched: [...result.touched] })).digest('hex') };
  } catch (error) { const value = error as { name: string; code?: string; message: string }; server = { status: 'error', name: value.name, code: value.code, message: value.message }; }
  const snapshot = { areaId: area.areaId, areaRevision: area.revision, truncated: false, placements: area.placements.map(p => ({ placementId: p.placementId, kind: p.resourceRef.kind, name: p.placementId, ...(p.parentPlacementId !== undefined ? { parentPlacementId: p.parentPlacementId } : {}), locked: p.locked })) };
  const plan = parseFastCanvasPlan(JSON.stringify({ status: 'planned', operations }), { mode: 'canvas-only', intent: 'Group selected cards', snapshot });
  return { id: input.id, server, ui: placementGroupSelection(area, input.selected, locals), planner: plan.status === 'planned' ? { status: 'planned', operations: plan.request.operations } : plan };
}
