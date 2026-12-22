// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '../src/validate.js';

const action = { clientRequestId: 'request', conversationId: 'conversation', expectedAreaRevision: 1, expectedWorkingSetRevision: 0,
  intent: { clientRequestId: 'request', intent: 'Arrange cards', boardId: 'board', expectedBoardRevision: 1, inputArtifactRefs: [], selectionRefs: [], annotations: [] } };
test('canvas-only command is optional, bounded and cannot carry extra authority', () => {
  assert.doesNotThrow(() => assertContract('CanvasVisualAction', action));
  for (const selectedPlacementIds of [[], ['card:one', 'group:two']]) assert.doesNotThrow(() => assertContract('CanvasVisualAction', { ...action, command: { kind: 'canvas-arrangement', selectedPlacementIds } }));
  for (const command of [
    { kind: 'rhino-edit', selectedPlacementIds: [] },
    { kind: 'canvas-arrangement', selectedPlacementIds: ['same', 'same'] },
    { kind: 'canvas-arrangement', selectedPlacementIds: Array.from({ length: 151 }, (_, index) => String(index)) },
    { kind: 'canvas-arrangement', selectedPlacementIds: [], allowHostWrites: true },
    { kind: 'canvas-arrangement' },
  ]) assert.throws(() => assertContract('CanvasVisualAction', { ...action, command }));
});
