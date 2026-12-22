// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { aimoDocuments, PromptContextDoc, renderCoreSections, sectionBudgets, type CorePromptDocuments } from '../src/index.js';
import { canvasTools, SetConstraintSchema } from '../src/tools/canvas.js';
import { identity } from './helpers.js';

function documents(): CorePromptDocuments {
  return {
    identity: { ...identity }, context: { ...PromptContextDoc.definition.initial(), pageRoot: '/aimo/host/snapshot-0123456789abcdef' },
    snapshot: { ...aimoDocuments['aimo.snapshot'].definition.initial(), snapshotId: 'snapshot', completeness: 'complete' },
    createdTargets: { targets: [] }, scope: { revision: 0, entries: [] }, unresolved: { executions: [] },
  };
}

it('constraint-authoring D3: the delivery contract is no longer truncated and constraints have their own section', () => {
  const sections = renderCoreSections(documents());
  for (const key of ['aimo.delivery_contract', 'aimo.constraints'] as const) {
    const section = sections.find(value => value.key === key)!;
    assert.match(section.body, /completeness: complete; included: \d+; omitted: 0;/, key);
    assert.ok(Buffer.byteLength(section.body) <= sectionBudgets[key], key);
  }
  const constraints = sections.find(value => value.key === 'aimo.constraints')!.body;
  assert.match(constraints, /aimo_set_constraint/); assert.match(constraints, /resource ref/);
  assert.ok(Buffer.byteLength(JSON.parse(constraints.split('\n')[0]!).instruction) <= 300);
});

it('aimo_set_constraint is registered beside the anchor tools and names what the server needs', () => {
  const tools = canvasTools({ invoke: async () => ({ ok: true, value: {} }) });
  assert.ok(tools.some(tool => tool.name === 'aimo_set_constraint'));
  assert.ok(tools.some(tool => tool.name === 'aimo_create_visual') && tools.some(tool => tool.name === 'aimo_confirm_anchor'));
  assert.deepEqual([...(SetConstraintSchema.required ?? [])].sort(), ['kind', 'name', 'target']);
  assert.deepEqual(Object.keys(SetConstraintSchema.properties).sort(), ['constraint', 'kind', 'name', 'observed', 'source', 'target']);
});

it('intent constraints expose qualitative targets and boolean observations and explain when to persist them', () => {
  const section = renderCoreSections(documents()).find(value => value.key === 'aimo.constraints')!;
  assert.match(section.body, /kind=\\?"intent/); assert.match(section.body, /one-off instructions/); assert.match(section.body, /value:true\|false/); assert.match(section.body, /confidence/);
  const schema = JSON.stringify(SetConstraintSchema);
  for (const name of ['intent', 'artifact.region', 'artifact.text', 'artifact.whole', 'confidence']) assert.ok(schema.includes(name), name);
  assert.ok(schema.includes('maxLength":120'));
});
