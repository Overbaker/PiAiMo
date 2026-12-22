// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '../src/index.js';

const placement = { placementId: 'placement-1', resourceRef: { kind: 'task', resourceId: 'run.one' }, position: { x: 0, y: 0 }, width: 340, height: 250, collapsed: false, locked: false };

test('a placement may be marked as sized by hand and is automatic otherwise', () => {
  assertContract('CanvasPlacement', placement);
  assertContract('CanvasPlacement', { ...placement, sizing: 'manual' });
  assert.throws(() => assertContract('CanvasPlacement', { ...placement, sizing: 'auto' }));
  assert.throws(() => assertContract('CanvasPlacement', { ...placement, sizing: true }));
});
