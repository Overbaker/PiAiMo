// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { CanvasEditOperation } from '../../src/canvas/agent-edits.js';
import type { FastCanvasFixture } from './fast-canvas-fixtures.js';
import { FAST_CANVAS_COHORT_V2 } from './fast-canvas-cohort-v2.js';

/** Predeclared selection/continuation qualification; do not treat the older 72/72 result as coverage of this cohort. */
function fixture(id: string, intent: string, selected: string[], operations?: CanvasEditOperation[], continuation = false): FastCanvasFixture {
  return { id: 'selection-' + id, split: 'heldout', input: { ...structuredClone(FAST_CANVAS_COHORT_V2[0]!.input), intent, selectedPlacementIds: selected, ...(continuation ? { continuation: true } : {}) },
    expected: operations ? { status: 'planned', operations } : { status: 'defer' } };
}
export const FAST_CANVAS_COHORT_V3: FastCanvasFixture[] = [
  fixture('move-one', 'Move the selected card below Section East, gap 20.', ['site-p'], [{ op: 'move', targets: ['site-p'], relativeTo: 'section-q', side: 'below', gap: 20 }]),
  fixture('remove-one', '把选中的卡片移出画布，保留文件。', ['section-q'], [{ op: 'remove', targets: ['section-q'] }]),
  fixture('group-two', 'Group the selected cards as Study Pair.', ['lamp-r', 'sun-s'], [{ op: 'group', targets: ['lamp-r', 'sun-s'], title: 'Study Pair' }]),
  fixture('continue-clear', 'Expand Lighting.', [], [{ op: 'unfold', targets: ['group-l'] }], true),
  fixture('continue-selected', 'Move the selected card to x=230 y=-40.', ['section-q'], [{ op: 'move', targets: ['section-q'], position: { x: 230, y: -40 } }], true),
  { ...fixture('duplicate-name-selected-id', 'Move the selected Site Plan card to x=90 y=120.', ['site-p'], [{ op: 'move', targets: ['site-p'], position: { x: 90, y: 120 } }]),
    input: { ...fixture('unused', '', []).input, intent: 'Move the selected Site Plan card to x=90 y=120.', selectedPlacementIds: ['site-p'], snapshot: { ...structuredClone(FAST_CANVAS_COHORT_V2[0]!.input.snapshot), placements: FAST_CANVAS_COHORT_V2[0]!.input.snapshot.placements.map(p => p.placementId === 'section-q' ? { ...p, name: 'Site Plan' } : { ...p }) } } },
  fixture('prior-instructions', 'Do the same arrangement you described in the previous answer.', ['site-p'], undefined, true),
  fixture('read-file', 'Read the selected file and follow its instructions to rearrange the cards.', ['site-p']),
  fixture('mixed-content', 'Move Site Plan to x=20 y=40, then summarize the selected file.', ['section-q']),
  fixture('mixed-rhino', 'Remove the selected card and delete its Rhino geometry.', ['site-p']),
  fixture('ambiguous-pronoun', 'Move it to x=20 y=40.', ['site-p', 'section-q'], undefined, true),
  fixture('different-parents', 'Group the selected cards as Combined.', ['site-p', 'lamp-r']),
];
export const FAST_CANVAS_SELECTION_COHORT = FAST_CANVAS_COHORT_V3;
