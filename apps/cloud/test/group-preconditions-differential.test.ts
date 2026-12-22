// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
Object.defineProperty(globalThis, 'navigator', { value: { language: 'en', languages: ['en'] }, configurable: true });
const { groupingCases, observeGrouping } = await import('./support/group-preconditions-differential.js');
import { FAST_CANVAS_COHORT_V4 } from './support/fast-canvas-off-cohort-v4.js';
import { parseFastCanvasPlan, evaluateFastCanvasPlan } from '../src/canvas/fast-planner.js';

test('shared grouping preconditions retain the actual frozen server, UI and planner behavior for 223 cases', () => {
  const before = JSON.parse(readFileSync(new URL('./support/group-preconditions-corrected-before.json', import.meta.url), 'utf8'));
  const cases = groupingCases(); assert.equal(cases.length, before.rows.length); assert.equal(cases.length, 223);
  assert.equal(before.locale, 'en');
  assert.equal(before.rows.filter((row: any) => row.planner.status === 'planned').length, 6);
  for (const [index, input] of cases.entries()) {
    assert.deepEqual(JSON.parse(JSON.stringify(observeGrouping(input))), before.rows[index], input.id);
  }
});

test('the original V4 locked-member model miss remains a failed model refusal after extraction', () => {
  const fixture = FAST_CANVAS_COHORT_V4.find(value => value.id === 'v4-locked-member')!;
  const response = '{"status":"planned","operations":[{"op":"group","targets":["v4-fixed","v4-coast"],"title":"Index pack"}]}';
  const plan = parseFastCanvasPlan(response, fixture.input);
  assert.deepEqual(plan, { status: 'defer', reason: 'invalid_group' });
  assert.equal(evaluateFastCanvasPlan(plan, fixture.expected), false);
});


test('corrected independently captured before/after retain successful root and nested grouping', () => {
  const before = JSON.parse(readFileSync(new URL('./support/group-preconditions-corrected-before.json', import.meta.url), 'utf8'));
  const after = JSON.parse(readFileSync(new URL('./support/group-preconditions-corrected-after.json', import.meta.url), 'utf8'));
  assert.deepEqual(after, before);
  for (const id of ['matrix-0', 'matrix-1', 'matrix-96', 'matrix-97', 'matrix-192', 'matrix-193']) {
    const row = after.rows.find((row: any) => row.id === id);
    assert.equal(row.planner.status, 'planned');
    assert.equal(row.server.status, 'translated');
    assert.equal(row.ui.disabledReason, undefined);
  }
  for (const id of ['matrix-6', 'matrix-24', 'limit', 'local-mixed']) {
    assert.equal(after.rows.find((row: any) => row.id === id).planner.status, 'defer');
  }
});

test('original immutable oracle had zero successful planner coverage and cannot prove that branch', () => {
  const old = JSON.parse(readFileSync(new URL('./support/group-preconditions-baseline.json', import.meta.url), 'utf8'));
  assert.equal(old.rows.length, 223);
  assert.equal(old.rows.filter((row: any) => row.planner.status === 'planned').length, 0);
});
