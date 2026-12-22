// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { validateHostInput } from '@aimo/host-api';
import { aimoDocuments, PromptContextDoc, renderCoreSections, sectionBudgets, type CorePromptDocuments } from '../src/index.js';
import { CanvasEditSchema, canvasTools, type CoreCanvasPort } from '../src/tools/canvas.js';
import { fakeHost, identity, openCore } from './helpers.js';

it('canvas edit schema bounds operations and reason and excludes retired verbs and area overrides', () => {
  const operation = { op: 'move', targets: ['card'], position: { x: 10, y: 20 } };
  assert.doesNotThrow(() => validateHostInput(CanvasEditSchema, { action: 'list' }));
  assert.doesNotThrow(() => validateHostInput(CanvasEditSchema, { action: 'edit', operations: Array(20).fill(operation), reason: '界'.repeat(80) }));
  for (const raw of [{ operations: Array(21).fill(operation) }, { reason: '界'.repeat(81) }, { areaId: 'foreign' }, { operations: [{ ...operation, op: 'set_view' }] }, { operations: [{ ...operation, op: 'reference' }] }, { operations: [{ ...operation, op: 'unreference' }] }, { operations: [{ ...operation, position: { x: 1e8, y: 0 } }] }]) assert.throws(() => validateHostInput(CanvasEditSchema, raw));
  const tool = canvasTools({ invoke: async () => ({ ok: true, value: {} }) }).find(tool => tool.name === 'aimo_canvas_edit')!;
  assert.ok(tool); assert.ok(tool.description!.length <= 700, `description: ${tool.description!.length}`);
});

it('canvas editing clause stays within 300 bytes and delivery section remains complete', () => {
  const documents: CorePromptDocuments = {
    identity, context: PromptContextDoc.definition.initial(),
    snapshot: { ...aimoDocuments['aimo.snapshot'].definition.initial(), snapshotId: 'snapshot', completeness: 'complete' },
    createdTargets: { targets: [] }, scope: { revision: 0, entries: [] }, unresolved: { executions: [] },
  };
  const section = renderCoreSections(documents).find(section => section.key === 'aimo.delivery_contract')!;
  const clause = section.pages[0]!.content.trim().split('\n').map(row => JSON.parse(row).instruction as string).find(text => text.includes('aimo_canvas_edit'))!;
  assert.ok(Buffer.byteLength(clause) <= 300); assert.match(clause, /Only when asked/); assert.match(clause, /list before edit/);
  assert.match(section.body, /completeness: complete; included: \d+; omitted: 0;/);
  assert.ok(Buffer.byteLength(section.body) <= sectionBudgets['aimo.delivery_contract']);
});

it('registered canvas edit forwards the bound identity and arguments through the extension port', async () => {
  const calls: Array<Parameters<CoreCanvasPort['invoke']>> = [];
  const port: CoreCanvasPort = { async invoke(...args) { calls.push(args); return { ok: true, value: { areaId: 'area', placements: [], truncated: false } }; } };
  const f = await openCore(Object.assign(fakeHost(), { canvas: port }));
  try {
    const result = await f.call('aimo_canvas_edit', { action: 'list' });
    assert.equal(result.isError, false); assert.equal(calls.length, 1);
    assert.equal(calls[0]![0].projectId, identity.projectId);
    assert.ok(calls[0]![1].taskId); assert.equal(calls[0]![1].callId, 'call-1');
    assert.equal(calls[0]![2], 'canvas_edit'); assert.deepEqual(calls[0]![3], { action: 'list' });
  } finally { await f.close(); }
});
