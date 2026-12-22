// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { scenarioInputText, startsScenario } from './scenario-input.mjs';

const input = '[E2E:canvas-edit] {"op":"fold"}\n\nInputs (reference metadata; exact versions):\n{"clientRequestId":"request-1"}';
const prefix = 'Task delivery objective: long; original admission 2026-10-21T10:00:00.000Z; deadline 2026-10-21T10:30:00.000Z. Publish verified partial artifacts with aimo_checkpoint within 120 seconds and at intervals no longer than 300 seconds. Do not lower acceptance criteria or claim success because time expired.\n\n';
test('known server preamble preserves the exact scenario and metadata for strings and joined text blocks', () => {
  for (const text of [prefix + input, prefix + '\n' + input]) {
    assert.equal(startsScenario(text), true);
    const normalized = scenarioInputText(text);
    assert.equal(normalized, input);
    assert.equal(normalized.split('\n\nInputs ')[0], '[E2E:canvas-edit] {"op":"fold"}');
    assert.deepEqual(JSON.parse(normalized.slice(normalized.indexOf('\n{') + 1)), { clientRequestId: 'request-1' });
  }
});
test('unprefixed marked inputs remain unchanged, including the existing program scenario form', () => {
  assert.equal(scenarioInputText(input), input); assert.equal(startsScenario(input), true);
  assert.equal(startsScenario('运行参数程序：[E2E:program] scenario'), true);
});
test('unknown, altered and repeated prefixes cannot hide an unmarked latest input', () => {
  for (const text of ['arbitrary prefix\n' + input, ' ' + input, prefix.replace('300 seconds', '301 seconds') + input, prefix + prefix + input, prefix + 'unmarked request\n' + input]) {
    assert.equal(startsScenario(text), false, text);
  }
});
