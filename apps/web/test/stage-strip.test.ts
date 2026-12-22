// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasPlacement, Run } from '@aimo/contracts/web';
import { projectStageStrips } from '../src/design-canvas/stage-strip.js';

const card = (runId: string, x: number, parentPlacementId?: string): CanvasPlacement => ({ placementId: `card-${runId}`, resourceRef: { kind: 'task', resourceId: runId }, position: { x, y: 0 }, width: 340, height: 250, collapsed: false, locked: false, ...(parentPlacementId ? { parentPlacementId } : {}) });
const run = (runId: string, state: 'done' | 'running' | 'failed' | 'waiting' = 'done') => ({ runId, conversationId: 'c', phase: state === 'running' ? 'running' : 'terminal', outcome: state === 'running' ? null : state === 'failed' ? 'failed' : 'succeeded', frozenInput: { intent: `Intent ${runId}` }, taskActions: state === 'waiting' ? [{ status: 'open' }] : [], deliverableRefs: [{ artifactId: `a-${runId}`, version: 1 }] }) as unknown as Run;

test('a task that needs attention splits the finished work around it into separate stages', () => {
  const ids = ['r1', 'r2', 'r3', 'r4', 'r5'], runs = [run('r1'), run('r2'), run('r3', 'waiting'), run('r4'), run('r5')];
  const stages = projectStageStrips(ids, runs, ids.map((id, index) => card(id, index * 400)));
  assert.deepEqual(stages.map(stage => stage.members), [['card-r1', 'card-r2'], ['card-r4', 'card-r5']]);
  assert.deepEqual(stages[0]!.box, { x: 0, y: 0, width: 740, height: 250 });
  assert.equal(stages[0]!.goal, 'Intent r1');
  assert.deepEqual(stages[1]!.deliverables.map(ref => ref.artifactId), ['a-r4', 'a-r5']);
});

test('single tasks, grouped cards and unplaced runs never form stages', () => {
  assert.deepEqual(projectStageStrips(['r1', 'r2'], [run('r1'), run('r2', 'running')], [card('r1', 0), card('r2', 400)]), []);
  assert.deepEqual(projectStageStrips(['r1', 'r2'], [run('r1'), run('r2')], [card('r1', 0, 'group'), card('r2', 400)]), [], 'a card inside a user container follows its container');
  assert.deepEqual(projectStageStrips(['r1', 'r2', 'r3'], [run('r1'), run('r2'), run('r3')], [card('r1', 0), card('r3', 800)]).map(stage => stage.members), [['card-r1', 'card-r3']], 'an unplaced run is skipped, not a break');
});

test('property: a stage never contains a task that is running, failed or waiting for a decision', () => {
  let seed = 9; const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const states = ['done', 'done', 'done', 'running', 'failed', 'waiting'] as const;
  for (let trial = 0; trial < 300; trial++) {
    const ids = Array.from({ length: 1 + Math.floor(random() * 15) }, (_, index) => `r${index}`);
    const runs = ids.map(id => run(id, states[Math.floor(random() * states.length)]!)), byId = new Map(runs.map(value => [value.runId, value]));
    const stages = projectStageStrips(ids, runs, ids.map((id, index) => card(id, index * 400)));
    for (const stage of stages) {
      assert.ok(stage.members.length >= 2);
      for (const member of stage.members) { const value = byId.get(member.slice(5))!; assert.equal(value.outcome, 'succeeded'); assert.equal(value.taskActions!.length, 0); }
    }
    assert.equal(new Set(stages.flatMap(stage => stage.members)).size, stages.reduce((sum, stage) => sum + stage.members.length, 0), 'a card belongs to at most one stage');
  }
});

test('auto view requires verified scope, explicit modes stay fixed and the stored mode is validated', async () => {
  const { effectiveViewMode, storedViewMode, STAGE_VIEW_KEY } = await import('../src/design-canvas/run-status.js');
  const done = run('a'), live = run('b', 'running');
  assert.equal(effectiveViewMode('auto', [done, live]), 'working');
  assert.equal(effectiveViewMode('auto', [done]), 'working', 'termination is not verification');
  assert.equal(effectiveViewMode('auto', []), 'working');
  assert.equal(effectiveViewMode('auto', [done], 'ready'), 'present');
  assert.equal(effectiveViewMode('auto', [done, live], 'ready'), 'working');
  assert.equal(effectiveViewMode('auto', [run('failed', 'failed')], 'ready'), 'working');
  assert.equal(effectiveViewMode('auto', [run('old-failure', 'failed'), done], 'ready'), 'working', 'unrelated success does not resolve previous failure');
  assert.equal(effectiveViewMode('auto', [run('old-failure', 'failed'), { ...done, continuationOfRunId: 'old-failure' }], 'ready'), 'present', 'successful explicit continuation resolves historical failure');
  assert.equal(effectiveViewMode('auto', [done], 'unresolved'), 'working');
  assert.equal(effectiveViewMode('working', [done]), 'working');
  assert.equal(effectiveViewMode('present', [live]), 'present');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) } });
  assert.equal(storedViewMode(), 'auto');
  values.set(STAGE_VIEW_KEY, 'present'); assert.equal(storedViewMode(), 'present');
  values.set(STAGE_VIEW_KEY, 'bogus'); assert.equal(storedViewMode(), 'auto');
});

test('a stage stands for everything its turns own: members and box cover the results, not only the intent cards', () => {
  const ids = ['r1', 'r2'], runs = [run('r1'), run('r2')];
  const result = { ...card('x', 400), placementId: 'result-r2', resourceRef: { kind: 'artifact' as const, resourceId: 'a-r2', version: 1 }, position: { x: 800, y: 300 } };
  const owned = (runIds: readonly string[]) => runIds.includes('r2') ? ['result-r2', 'row-slot:r1:1'] : [];
  const [stage] = projectStageStrips(ids, runs, [card('r1', 0), card('r2', 400), result], owned, new Map([['row-slot:r1:1', { x: 0, y: 600, width: 360, height: 260 }]]));
  assert.deepEqual(stage!.runIds, ['r1', 'r2']);
  assert.deepEqual(stage!.members, ['card-r1', 'card-r2', 'result-r2', 'row-slot:r1:1']);
  assert.deepEqual(stage!.box, { x: 0, y: 0, width: 1140, height: 860 });
});
