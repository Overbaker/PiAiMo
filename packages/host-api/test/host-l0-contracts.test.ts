// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateHostInput, AimoExecuteInputSchema, type ExecuteInput } from '../src/index.js';

test('L0 contract validation uses pinned Pi schemas and leaves caller arguments untouched', () => {
  const input: ExecuteInput = { targetRef: 'target', call: { kind: 'operation', name: 'read', version: '1', parameters: { value: [1, 2] } } };
  const before = structuredClone(input);
  const validated = validateHostInput<ExecuteInput>(AimoExecuteInputSchema, input);
  assert.deepEqual(input, before); assert.deepEqual(validated, input); assert.notEqual(validated, input);
  for (const invalid of [null, [], { ...input, secret: true }, { targetRef: '', call: input.call }, { ...input, call: { kind: 'code', lane: 'CSharpCode', source: 'one', path: '/project/two', description: 'Invalid' } }]) {
    assert.throws(() => validateHostInput(AimoExecuteInputSchema, invalid));
  }
});
