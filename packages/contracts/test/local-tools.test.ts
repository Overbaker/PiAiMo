// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { allowedLocalToolKinds, LOCAL_TOOL_KINDS, READ_ONLY_LOCAL_TOOL_KINDS } from '../src/local-tools.js';
import fc from 'fast-check';

test('P1 capabilities only narrow advertised operations and preserve canonical order', () => {
  const operations = fc.option(fc.array(fc.oneof(
    fc.constantFrom(...LOCAL_TOOL_KINDS),
    fc.string({ maxLength: 24 }).map(value => 'unknown:' + value),
  ), { maxLength: 24 }), { nil: undefined });
  fc.assert(fc.property(operations, fc.boolean(), fc.boolean(), (operations, available, readOnly) => {
    const advertised = new Set(operations ?? ['read', 'write', 'edit', 'bash', 'mcp_list', 'mcp_call']);
    const permissions = new Set<string>(readOnly ? READ_ONLY_LOCAL_TOOL_KINDS : LOCAL_TOOL_KINDS);
    const actual = allowedLocalToolKinds({ available, operations }, readOnly);
    assert.deepEqual(actual, available
      ? LOCAL_TOOL_KINDS.filter(kind => advertised.has(kind) && permissions.has(kind))
      : []);
    assert.equal(new Set(actual).size, actual.length);
    assert.ok(actual.every(kind => advertised.has(kind) && permissions.has(kind)));
    assert.deepEqual(actual, LOCAL_TOOL_KINDS.filter(kind => actual.includes(kind)));
    if (operations !== undefined) {
      const smaller = operations.slice(0, Math.floor(operations.length / 2));
      assert.ok(allowedLocalToolKinds({ available, operations: smaller }, readOnly)
        .every(kind => actual.includes(kind)));
      assert.deepEqual(allowedLocalToolKinds({
        available, operations: [...operations].reverse().concat(operations),
      }, readOnly), actual);
    }
  }), { numRuns: 100 });
});


test('local tool capabilities preserve canonical order and intersect read-only grants', () => {
  assert.deepEqual(allowedLocalToolKinds({ available: false, operations: LOCAL_TOOL_KINDS }, false), []);
  assert.deepEqual(allowedLocalToolKinds({ available: true }, false), ['read', 'write', 'edit', 'bash', 'mcp_list', 'mcp_call']);
  assert.deepEqual(allowedLocalToolKinds({ available: true }, true), ['read', 'mcp_list']);
  const runtime = { available: true, operations: ['mcp_list', 'powershell', 'unknown', 'read', 'read'] };
  assert.deepEqual(allowedLocalToolKinds(runtime, false), ['read', 'powershell', 'mcp_list']);
  assert.deepEqual(allowedLocalToolKinds(runtime, true), ['read', 'mcp_list']);
  assert.deepEqual(allowedLocalToolKinds({ available: true, operations: ['powershell'] }, true), []);
  assert.deepEqual(allowedLocalToolKinds({ available: true, operations: [] }, false), []);
  assert.deepEqual(allowedLocalToolKinds({ available: true, operations: ['unknown'] }, false), []);
});

test('advertised exploration tools are read-only, and legacy runtimes do not acquire them', () => {
  assert.deepEqual(allowedLocalToolKinds({ available: true, operations: ['grep', 'find', 'ls'] }, true), ['grep', 'find', 'ls']);
  for (const kind of ['grep', 'find', 'ls']) assert.equal(allowedLocalToolKinds({ available: true }, false).includes(kind as never), false);
});
