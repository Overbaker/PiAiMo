// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasPlacement, Run } from '@aimo/contracts/web';
import { lineageLinks } from '../src/design-canvas/lineage-links.js';

const card = (placementId: string, runId: string, x = 0, y = 0): CanvasPlacement => ({ placementId, resourceRef: { kind: 'task', resourceId: runId }, position: { x, y }, width: 340, height: 250, collapsed: false, locked: false });
const run = (runId: string, conversationId: string, previousRunId?: string, mode?: 'continue' | 'fork') => ({ runId, conversationId, frozenInput: { intent: runId, ...(previousRunId ? { previousRunId } : {}) }, ...(mode && previousRunId ? { lineage: { sourceRunId: previousRunId, sourceConversationId: 'c', mode, boundaryEntryId: null } } : {}) }) as unknown as Run;
const boxes = (placements: CanvasPlacement[]) => new Map(placements.map(value => [value.placementId, { ...value.position, width: value.width, height: value.height }]));

test('lineage edges connect the chosen card to its result and say continue or branch', () => {
  const placements = [card('a', 'r1'), card('b', 'r2', 370, 0), card('c', 'r3', 370, 280)];
  const links = lineageLinks(placements, [run('r1', 'c'), run('r2', 'c', 'r1', 'continue'), run('r3', 'd', 'r1', 'fork')], boxes(placements));
  assert.deepEqual(links.map(link => [link.source, link.target, link.fork]), [['a', 'b', false], ['a', 'c', true]]);
  assert.deepEqual([links[0]!.sourceHandle, links[0]!.targetHandle], ['@side-right', '@side-left']);
  const below = lineageLinks([card('a', 'r1'), card('b', 'r2', 0, 300)], [run('r1', 'c'), run('r2', 'c', 'r1')], boxes([card('a', 'r1'), card('b', 'r2', 0, 300)]));
  assert.deepEqual([below[0]!.sourceHandle, below[0]!.targetHandle, below[0]!.fork], ['@side-bottom', '@side-top', false], 'without lineage the conversations decide');
});

test('property: one edge per run whose ancestor and own task cards are both placed', () => {
  let seed = 3; const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  for (let trial = 0; trial < 200; trial++) {
    const runs: Run[] = [], placements: CanvasPlacement[] = [];
    for (let index = 0; index < 12; index++) {
      const previous = index && random() < .7 ? `r${Math.floor(random() * (index + 2))}` : undefined;
      runs.push(run(`r${index}`, random() < .5 ? 'c' : 'd', previous, random() < .5 ? 'fork' : 'continue'));
      if (random() < .75) placements.push(card(`p${index}`, `r${index}`, index * 400, 0));
    }
    if (random() < .3) placements.push({ ...card('artifact', 'r0'), resourceRef: { kind: 'artifact', resourceId: 'r0', version: 1 } });
    const placed = new Set(placements.filter(value => value.resourceRef.kind === 'task').map(value => value.resourceRef.resourceId));
    const expected = runs.filter(value => value.frozenInput.previousRunId && value.frozenInput.previousRunId !== value.runId && placed.has(value.frozenInput.previousRunId) && placed.has(value.runId)).length;
    assert.equal(lineageLinks(placements, runs, boxes(placements)).length, expected);
  }
});
