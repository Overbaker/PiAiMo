// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFastCanvasPlan, readyFastCanvasRequest, planFastCanvas, evaluateFastCanvasPlan } from '../src/canvas/fast-planner.js';
import { FAST_CANVAS_FIXTURES } from './support/fast-canvas-fixtures.js';
import { FAST_CANVAS_COHORT_V2 } from './support/fast-canvas-cohort-v2.js';

const input = FAST_CANVAS_FIXTURES[0]!.input;
const answer = JSON.stringify({ status: 'planned', operations: [{ op: 'move', targets: ['card-a'], relativeTo: 'card-b', side: 'right', gap: 40 }], reason: 'Move the requested card' });
test('planner preserves exact operation and requires the identical snapshot before execution', () => {
  const plan = parseFastCanvasPlan(answer, input);
  assert.equal(evaluateFastCanvasPlan(plan, FAST_CANVAS_FIXTURES[0]!.expected), true);
  assert.ok(readyFastCanvasRequest(plan, structuredClone(input.snapshot)));
  assert.equal(readyFastCanvasRequest(plan, { ...input.snapshot, areaRevision: 8 }), undefined);
  const changed = structuredClone(input.snapshot); changed.placements[0]!.protected = true;
  assert.equal(readyFastCanvasRequest(plan, changed), undefined);
});
test('planner rejects unauthorized verbs, invented targets and misleading output envelopes', () => {
  for (const operations of [
    [{ op: 'place', artifactRef: { artifactId: 'x', version: 1 } }],
    [{ op: 'remove', targets: ['task-2'] }],
    [{ op: 'remove', targets: ['invented'] }],
    [{ op: 'move', targets: ['card-a'], relativeTo: 'card-a', side: 'right' }],
    [{ op: 'fold', targets: ['card-a'] }],
    [{ op: 'rename_group', targets: ['card-a'], title: 'Oops' }],
  ]) assert.equal(parseFastCanvasPlan(JSON.stringify({ status: 'planned', operations, reason: 'test' }), input).status, 'defer');
  assert.equal(parseFastCanvasPlan('```json\n' + answer + '\n```', input).status, 'planned');
  assert.equal(parseFastCanvasPlan('explanation\n```json\n' + answer + '\n```', input).status, 'defer');
  assert.equal(parseFastCanvasPlan(JSON.stringify({ status: 'defer', reason: 'No', operations: [] }), input).status, 'defer');
});

test('compact contract and legacy explanations produce identical guarded operations', () => {
  const legacy = JSON.parse(answer);
  const compact = { status: 'planned', operations: legacy.operations };
  const plans = [compact, legacy, { ...legacy, reason: 'Long explanation '.repeat(30) }].map(value => parseFastCanvasPlan(JSON.stringify(value), input));
  assert.ok(plans.every(plan => plan.status === 'planned'));
  assert.deepEqual(plans[0], plans[1]); assert.deepEqual(plans[1], plans[2]);
  assert.equal(evaluateFastCanvasPlan(parseFastCanvasPlan('{"status":"defer","reasonCode":"out_of_scope","operations":[]}', input), { status: 'defer' }), true);
  assert.equal(evaluateFastCanvasPlan(parseFastCanvasPlan('{"status":"defer","reasonCode":"invented"}', input), { status: 'defer' }), false);
  assert.equal(parseFastCanvasPlan(JSON.stringify({ ...compact, reasonCode: 'uncertain' }), input).status, 'defer');
});
test('fresh predeclared cohort has unique IDs and valid exact expected operations', () => {
  assert.ok(FAST_CANVAS_COHORT_V2.length >= 20);
  assert.equal(new Set(FAST_CANVAS_COHORT_V2.map(value => value.id)).size, FAST_CANVAS_COHORT_V2.length);
  for (const fixture of FAST_CANVAS_COHORT_V2) if (fixture.expected.status === 'planned') {
    const plan = parseFastCanvasPlan(JSON.stringify({ status: 'planned', operations: fixture.expected.operations }), fixture.input);
    assert.equal(evaluateFastCanvasPlan(plan, fixture.expected), true, fixture.id);
  }
});
test('truncated snapshots skip inference, while timeout and caller cancellation discard late answers', async () => {
  let calls = 0;
  const port = async () => { calls++; return { text: answer, model: 'test' }; };
  assert.equal((await planFastCanvas({ ...input, snapshot: { ...input.snapshot, truncated: true } }, port)).plan.status, 'defer');
  assert.equal(calls, 0);
  const result = await planFastCanvas(input, () => new Promise(() => {}), { timeoutMs: 5 });
  assert.deepEqual(result.plan, { status: 'defer', reason: 'timeout' });
  const controller = new AbortController(); controller.abort();
  assert.deepEqual((await planFastCanvas(input, port, { signal: controller.signal })).plan, { status: 'defer', reason: 'cancelled' });
  assert.equal(calls, 0);
});
test('scoring catches wrong semantics and preserves model usage for the durable caller', async () => {
  const result = await planFastCanvas(input, async () => ({ text: answer, model: 'model-under-test', usage: { input: 12, output: 40 } }));
  assert.equal(result.model, 'model-under-test'); assert.deepEqual(result.usage, { input: 12, output: 40 });
  assert.equal(evaluateFastCanvasPlan(result.plan, { status: 'planned', operations: [{ op: 'remove', targets: ['card-a'] }] }), false);
  assert.equal(evaluateFastCanvasPlan(result.plan, { status: 'defer' }), false);
  assert.equal(evaluateFastCanvasPlan(parseFastCanvasPlan('not json', input), { status: 'defer' }), false);
  assert.equal(evaluateFastCanvasPlan(parseFastCanvasPlan('{"status":"defer","reason":"Ambiguous target"}', input), { status: 'defer' }), true);
});
