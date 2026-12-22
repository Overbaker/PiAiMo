// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { todoGuidance, todoSchema } from '../src/task-progress.js';

const source = readFileSync(new URL('../src/task-progress.ts', import.meta.url), 'utf8');

/**
 * The plan tool rejected `create` for a missing `reason` while its guidance mentioned reason only
 * for "plan changes/deletion/clear" (2026-09-14 [18] → [21]: one rejected call, one retry, ~7s).
 * A precondition the model cannot read from the tool definition is a round trip the model cannot
 * avoid, so the guidance and the validator are held together here.
 */
test('D7 every reason precondition the validator enforces is stated in the guidance', () => {
  // The condition is the sentence's subject: "调整计划需要说明 reason。" -> "调整计划".
  const required = [...source.matchAll(/reject\('([^']*?)需要说明\s*reason/gu)].map(match => match[1]!.trim());
  assert.ok(required.length >= 2, 'expected the reason-required rejections to be present, found ' + required.length);
  for (const condition of required) {
    assert.ok(condition, 'a reason rejection must name its condition');
    assert.ok(todoGuidance.includes(condition), `guidance never states the condition "${condition}" that the validator rejects on`);
  }

  // Rejections that merely instruct the model to *use* reason are a different family, but they
  // still describe a rule the model can only learn by being rejected. This one was found by this
  // guard: a created step's kind is immutable, which the guidance had never said.
  const instructions = [...source.matchAll(/reject\('([^']*reason[^']*)'\)/g)].map(match => match[1]!).filter(text => !/需要说明\s*reason/u.test(text));
  for (const instruction of instructions) {
    const subject = instruction.split('，')[0]!.trim();
    assert.ok(todoGuidance.includes('kind is fixed once created') || todoGuidance.includes(subject), `guidance never states the rule behind "${instruction}"`);
  }
});

test('D7 the guidance names when create needs a reason, not only plan edits', () => {
  assert.ok(todoGuidance.includes('新增步骤'));
  assert.ok(todoGuidance.includes('调整计划'));
  assert.match(todoGuidance, /left pending/, 'the guidance must say which create calls are affected');
  assert.ok(!/Use reason for plan changes\/deletion\/clear/.test(todoGuidance), 'the old incomplete sentence must be gone');
});

test('D7 the reason parameter carries the same preconditions in its schema description', () => {
  const reason = (todoSchema.properties as Record<string, { description?: string }>).reason;
  assert.ok(reason?.description, 'reason must describe when it is required');
  assert.ok(reason.description.includes('新增步骤'));
  assert.ok(reason.description.includes('调整计划'));
});

test('batch guidance and schema agree on bounds, local references and unchanged completion rules',()=>{
  const batch=todoSchema.properties.steps;
  assert.equal(batch.minItems,1);assert.equal(batch.maxItems,16);
  assert.match(todoGuidance,/action=batch with 1–16 steps/);
  assert.match(todoGuidance,/Integer blockedBy\/parent references mean existing plan IDs/);
  assert.match(todoGuidance,/string keys mean batch steps, including forward references/);
  assert.match(todoGuidance,/batch creates pending steps only/);
  assert.match(todoGuidance,/64-step history bound/);
  assert.match(todoGuidance,/one batch reason once any existing step has left pending/);
  assert.match(todoGuidance,/Same-run recovery reuses persisted step IDs/);
  assert.match(todoGuidance,/priorPlans are scoped historical evidence/);
});
