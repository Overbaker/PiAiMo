// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSnapshot } from '../src/host/snapshot.js';
import { discovery } from './snapshot-fixture.js';

test('snapshot compact index and operation pages explain capture artifacts and exact-generation managed exports', () => {
  const input = discovery();
  const original = input.observations[0]!.capabilities.operations[0]!;
  input.observations[0]!.capabilities.operations = ['capture_viewport', 'export_snapshot'].map(name => ({ ...original,
    name, version: '1.0.0', mutability: 'read_only',
    parameterSchema: name === 'export_snapshot'
      ? { type: 'object', required: ['Path'], properties: { Path: { type: 'string' } }, additionalProperties: false }
      : { type: 'object', properties: { Width: { type: 'integer' }, Height: { type: 'integer' } }, additionalProperties: false },
  }));
  const snapshot = buildSnapshot(input, 0, 'fixture');
  const rows = snapshot.pages.filter(page => page.path.endsWith('.index.jsonl')).flatMap(page => page.content.trim().split('\n').map(line => JSON.parse(line)));
  for (const operation of snapshot.operationIndex) {
    const page = snapshot.pages.find(page => page.path === operation.schemaRef.split('#')[0])!;
    const full = JSON.parse(page.content);
    const row = rows.find(row => row.name === operation.name)!;
    assert.equal(full.description, row.description);
    assert.equal(operation.description, row.description);
    if (operation.name === 'capture_viewport') {
      assert.match(row.description, /Omit managedOutput and Path/);
      assert.match(row.description, /image is returned as an artifact/);
      assert.match(row.description, /readPath/);
      assert.ok(!Object.hasOwn(full.parameterSchema.properties, 'Path'));
    } else {
      assert.match(row.description, /managedOutput.*result\.3dm/);
      assert.match(row.description, /expectedGeneration.*afterReceipt/);
      assert.match(row.description, /Path=aimo-managed-output/);
      assert.match(row.description, /defaults to managedOutput/);
      assert.match(row.description, /uploaded artifact in its receipt/);
      assert.deepEqual(full.parameterSchema.required, ['Path']);
    }
  }
});
