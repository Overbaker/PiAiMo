// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { buildSnapshot } from '../src/host/snapshot.js';
import { catalogHash } from '../src/host/catalog.js';
import { SNAPSHOT_INDEX_PAGE_BYTES } from '../src/host/snapshot-pages.js';
import { discovery } from './snapshot-fixture.js';

function catalogDiscovery(count: number) {
  const input = discovery();
  const operation = input.observations[0]!.capabilities.operations[0]!;
  input.observations[0]!.capabilities.operations = Array.from({ length: count }, (_, index) => ({ ...operation,
    name: `operation_${index.toString().padStart(3, '0')}`, version: '1.0.0', mutability: index % 2 ? 'read_only' as const : 'mutating' as const,
    parameterSchema: { type: 'object', required: ['DocumentId'], additionalProperties: false,
      properties: Object.fromEntries(Array.from({ length: 16 }, (_, parameter) => [parameter ? `Parameter${parameter}` : 'DocumentId',
        { type: 'string', description: 'Parameter description '.repeat(6) }])) },
  }));
  return input;
}

test('a production-sized catalog has short JSON lines, a compact complete index and small schema pages', () => {
  const input = catalogDiscovery(51);
  const snapshot = buildSnapshot(input, 0, 'fixture');
  const catalogList = JSON.parse(snapshot.pages.at(-1)!.content).catalogs;
  const catalog = snapshot.pages.find(page => page.path === catalogList[0].path)!;
  assert.ok(Buffer.byteLength(catalog.content) > 50 * 1024);
  assert.ok(catalog.content.split('\n').length > 2000);
  for (const page of snapshot.pages) {
    assert.ok(Math.max(...page.content.split('\n').map(line => Buffer.byteLength(line))) < 4096, page.path);
    if (page.path.includes('.operation-')) assert.ok(Buffer.byteLength(page.content) < 24 * 1024, page.path);
  }
  assert.deepEqual(JSON.parse(catalog.content).catalog.operations.map((operation: { name: string }) => operation.name), snapshot.operationIndex.map(operation => operation.name));
  assert.equal(catalogList[0].catalogHash, catalogHash(input.observations[0]!.capabilities));
  const indexes = catalogList[0].indexPaths.map((path: string) => snapshot.pages.find(page => page.path === path)!);
  assert.equal(indexes.length, 1);
  assert.ok(Buffer.byteLength(indexes[0].content) < SNAPSHOT_INDEX_PAGE_BYTES);
  const rows = indexes.flatMap((page: { content: string }) => page.content.trim().split('\n').map(line => JSON.parse(line)));
  assert.equal(rows.length, 51);
  for (const [index, row] of rows.entries()) {
    assert.equal(row.name, snapshot.operationIndex[index]!.name);
    assert.equal(row.version, '1.0.0');
    assert.equal(row.mutability, snapshot.operationIndex[index]!.mutability);
    assert.match(row.parameters, /DocumentId!:string/);
    assert.ok(!row.parameters.includes('\n'));
    const schema = snapshot.pages.find(page => page.path === snapshot.operationIndex[index]!.schemaRef.split('#')[0]);
    assert.ok(schema);
    assert.deepEqual(JSON.parse(schema.content).parameterSchema, input.observations[0]!.capabilities.operations[index]!.parameterSchema);
  }
});

test('large catalog indexes paginate below the byte limit without losing operation versions', () => {
  fc.assert(fc.property(fc.integer({ min: 60, max: 200 }), count => {
    const input = catalogDiscovery(count);
    const snapshot = buildSnapshot(input, 0, 'fixture');
    const indexes = snapshot.pages.filter(page => /\.index(?:-\d+)?\.jsonl$/.test(page.path));
    assert.ok(indexes.length > 1);
    const rows = indexes.flatMap(page => {
      assert.ok(Buffer.byteLength(page.content) <= SNAPSHOT_INDEX_PAGE_BYTES);
      return page.content.trim().split('\n').map(line => JSON.parse(line));
    });
    assert.deepEqual(rows.map(row => [row.name, row.version]), snapshot.operationIndex.map(operation => [operation.name, operation.version]));
  }), { seed: 81008, numRuns: 24 });
});


test('pretty page bytes are deterministic when schema object keys arrive in another order', () => {
  const input = catalogDiscovery(3);
  const reordered = structuredClone(input);
  for (const operation of reordered.observations[0]!.capabilities.operations) {
    const schema = operation.parameterSchema as { properties: Record<string, unknown> };
    schema.properties = Object.fromEntries(Object.entries(schema.properties).reverse());
  }
  const before = buildSnapshot(input, 0, 'fixture');
  const after = buildSnapshot(reordered, 0, 'fixture');
  assert.equal(before.document.contentHash, after.document.contentHash);
  assert.deepEqual(before.pages, after.pages);
});
