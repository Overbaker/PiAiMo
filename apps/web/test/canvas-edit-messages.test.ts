// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasPlacement, CanvasTaskArea, Message, Run } from '@aimo/contracts/web';
import { canvasEditMessage, canvasEditMessages, patchApplies } from '../src/design-canvas/canvas-edit-messages.js';
import { applyCanvasEdit } from '../src/design-canvas/canvas-history.js';

const at = '2026-10-16T00:00:00Z';
const before: CanvasPlacement = { placementId: 'card', resourceRef: { kind: 'artifact', resourceId: 'image', version: 1 }, position: { x: 0, y: 0 }, width: 340, height: 250, collapsed: false, locked: false };
const after = { ...before, position: { x: 800, y: 600 } };
// Wire fixture follows REVIEW D4: patch has changes, without the browser-only kind discriminator.
const body = () => ({ status: 'suggested', author: { kind: 'agent', runId: 'run', toolCallId: 'call', at }, reason: 'Move right', areaId: 'area', areaRevision: 1,
  operations: [{ op: 'move', targets: ['card'], position: after.position }], patch: { changes: [{ placementId: 'card', index: 0, before, after }] }, protected: [{ placementId: 'card', why: 'human_edit' }] });
const message = (value: unknown = body(), fields: Partial<Message> = {}): Message => ({ messageId: 'canvas-edit:run:digest', runId: 'run', role: 'tool', text: JSON.stringify(value), tool: { name: 'aimo_canvas_edit', status: 'succeeded', toolCallId: 'call' }, artifactRefs: [], createdAt: at, ...fields });
const area = (placements: CanvasPlacement[]): CanvasTaskArea => ({ placements } as CanvasTaskArea);

test('D4 messages preserve operations and construct a replayable browser patch', () => {
  for (const status of ['suggested', 'applied']) {
    const parsed = canvasEditMessage(message({ ...body(), status }))!;
    assert.equal(parsed.status, status); assert.equal(parsed.author.kind, 'agent');
    assert.deepEqual(parsed.operations, body().operations); assert.deepEqual(parsed.protected, body().protected);
    assert.equal(parsed.patch.kind, 'patch'); assert.ok(patchApplies(area([before]), parsed.patch));
    const edited = applyCanvasEdit(area([before]), parsed.patch, 'redo');
    assert.ok(patchApplies(edited, parsed.patch, 'after'));
    assert.deepEqual(applyCanvasEdit(edited, parsed.patch, 'undo').placements, [before]);
  }
});

test('patch preconditions compare canonical whole placements, including add and remove absence', () => {
  const patch = canvasEditMessage(message())!.patch;
  const { resourceRef, ...fields } = before;
  assert.ok(patchApplies(area([{ resourceRef, ...fields }]), patch), 'property order is immaterial');
  assert.equal(patchApplies(area([{ ...before, resourceRef: { ...resourceRef, label: 'Human renamed' } }]), patch), false);
  assert.equal(patchApplies(area([]), patch), false);
  const addition = { kind: 'patch' as const, changes: [{ placementId: 'card', index: 0, after }] };
  assert.ok(patchApplies(area([]), addition)); assert.equal(patchApplies(area([before]), addition), false);
  const removal = { kind: 'patch' as const, changes: [{ placementId: 'card', index: 0, before }] };
  assert.ok(patchApplies(area([]), removal, 'after')); assert.equal(patchApplies(area([after]), removal, 'after'), false);
  assert.ok(patchApplies(area([before, { ...after, placementId: 'unrelated' }]), patch), 'unrelated edits do not stale a proposal');
});

test('invalid and foreign tool messages cannot supply patches', () => {
  const invalid: unknown[] = [null, {}, { ...body(), status: 'done' }, { ...body(), author: { ...body().author, kind: 'human' } },
    { ...body(), author: { ...body().author, runId: 'other' } }, { ...body(), author: { ...body().author, at: 'yesterday' } },
    { ...body(), reason: 'x'.repeat(81) }, { ...body(), areaRevision: -1 }, { ...body(), areaRevision: 1.5 }, { ...body(), areaId: '../other' },
    { ...body(), operations: [] }, { ...body(), operations: Array(21).fill(body().operations[0]) }, { ...body(), operations: [{ op: 'set_view', targets: ['card'] }] },
    { ...body(), operations: [{ op: 'move', targets: [] }] }, { ...body(), patch: { changes: [] } },
    { ...body(), patch: { changes: [...body().patch.changes, ...body().patch.changes] } },
    ...[-1, 0.5, 2000].map(index => ({ ...body(), patch: { changes: [{ ...body().patch.changes[0], index }] } })),
    { ...body(), patch: { changes: [{ placementId: 'card', index: 0 }] } },
    { ...body(), patch: { changes: [{ ...body().patch.changes[0], after: { ...after, placementId: 'wrong' } }] } },
    { ...body(), patch: { changes: [{ ...body().patch.changes[0], after: { ...after, position: { x: 'bad', y: 0 } } }] } },
    { ...body(), protected: [{ placementId: 'card', why: 42 }] }];
  for (const value of invalid) assert.equal(canvasEditMessage(message(value)), undefined, JSON.stringify(value));
  for (const fields of [{ role: 'assistant' }, { incomplete: true }, { messageId: 'another' }, { runId: 'other' }, { text: '{bad' }, { text: 'x'.repeat(1048577) }, { tool: { name: 'aimo_decision' } }] as Partial<Message>[]) assert.equal(canvasEditMessage(message(body(), fields)), undefined);
});

test('run projections deduplicate by message id and respect the latest replacement', () => {
  const run = { runId: 'run' } as Run, first = message();
  assert.equal(canvasEditMessages(run, [first, first]).length, 1);
  assert.equal(canvasEditMessages(run, [first, message(null)]).length, 0);
  assert.equal(canvasEditMessages({ runId: 'other' } as Run, [first]).length, 0);
});
