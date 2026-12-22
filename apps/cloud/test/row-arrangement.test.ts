// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasPlacement, CanvasTaskArea } from '@aimo/contracts';
import { arrangementArea } from '../src/canvas/row-arrangement.js';
import type { RunRecord } from '../src/records.js';
import type { Store } from '../src/store.js';

const ref = (artifactId: string) => ({ artifactId, version: 1 });
const card = (artifactId: string, extra: Partial<CanvasPlacement> = {}): CanvasPlacement => ({ placementId: `card-${artifactId}`, resourceRef: { kind: 'artifact', resourceId: artifactId, version: 1 }, position: { x: 0, y: 0 }, width: 340, height: 250, collapsed: false, locked: false, ...extra });
const record = (runId: string, run: Partial<RunRecord['run']>, inputs: string[] = []): RunRecord => ({ projectId: 'p', run: { runId, phase: 'terminal', deliverableRefs: [], artifactRefs: [], ...run, frozenInput: { inputArtifactRefs: inputs.map(ref), selectionRefs: [] } } } as unknown as RunRecord);

test('a composition may group what its row owns: deliverables, placed artifacts and inputs only it read (card-ownership D7)', () => {
  const r1 = record('r1', { deliverableRefs: [ref('d')], artifactRefs: [ref('placed'), ref('unplaced')] }, ['mine', 'shared', 'theirs-out']);
  const r2 = record('r2', { deliverableRefs: [ref('theirs-out')] }, ['shared']);
  const area = { areaId: 'a', projectId: 'p', runRefs: ['r1', 'r2'], adoptedRefs: [], placements: ['d', 'placed', 'mine', 'shared', 'theirs-out'].map(id => card(id)) } as unknown as CanvasTaskArea;
  const records = new Map([['r1', r1], ['r2', r2]]);
  const store = { all: () => [area], get: (kind: string, key: string) => kind === 'run' ? records.get(key) : undefined } as unknown as Store;
  assert.deepEqual(arrangementArea(store, r1)!.groupable.map(value => value.artifactId), ['d', 'placed', 'mine']);
});
