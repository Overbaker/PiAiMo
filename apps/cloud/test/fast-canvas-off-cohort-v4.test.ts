// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { FAST_CANVAS_FIXTURES } from './support/fast-canvas-fixtures.js';
import { FAST_CANVAS_COHORT_V2 } from './support/fast-canvas-cohort-v2.js';
import { FAST_CANVAS_COHORT_V3 } from './support/fast-canvas-selection-cohort.js';
import { FAST_CANVAS_COHORT_V4 } from './support/fast-canvas-off-cohort-v4.js';
import { parseFastCanvasPlan, evaluateFastCanvasPlan, fastCanvasPrompt } from '../src/canvas/fast-planner.js';
test('V4 has 28 new frozen inputs, valid planned outputs and explicit semantic refusals', () => {
  const previous = new Set([...FAST_CANVAS_FIXTURES, ...FAST_CANVAS_COHORT_V2, ...FAST_CANVAS_COHORT_V3].map(f => JSON.stringify(f.input)));
  assert.equal(FAST_CANVAS_COHORT_V4.length, 28);
  assert.equal(new Set(FAST_CANVAS_COHORT_V4.map(f => f.id)).size, 28);
  for (const fixture of FAST_CANVAS_COHORT_V4) {
    assert.equal(previous.has(JSON.stringify(fixture.input)), false);
    const text = fixture.expected.status === 'planned' ? JSON.stringify(fixture.expected) : JSON.stringify({ status: 'defer', reasonCode: 'uncertain' });
    assert.equal(evaluateFastCanvasPlan(parseFastCanvasPlan(text, fixture.input), fixture.expected), true, fixture.id);
    assert.equal(evaluateFastCanvasPlan(parseFastCanvasPlan('not json', fixture.input), fixture.expected), false, fixture.id);
    assert.equal(fastCanvasPrompt(fixture.input).system, fastCanvasPrompt(FAST_CANVAS_COHORT_V4[0]!.input).system);
  }
});
