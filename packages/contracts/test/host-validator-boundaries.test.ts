// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { build } from 'esbuild';
import fc from 'fast-check';
import * as full from '../src/index.js';
import * as web from '../src/web.js';
import type { SchemaName } from '../src/index.js';

interface Fixture { name: string; schema: SchemaName; value: unknown }
const fixtures = JSON.parse(await readFile(new URL('../protocol/fixtures.json', import.meta.url), 'utf8')) as { valid: Fixture[]; invalid: Fixture[] };
const reachable = fixtures.valid.filter(fixture => Object.hasOwn(web.schemas, fixture.schema));
const accepts = (validate: typeof full.assertContract, name: SchemaName, value: unknown): boolean => {
  try { validate(name, value); return true; } catch { return false; }
};

test('web fixtures preserve full strict validation and reject transport-only schemas', () => {
  assert.ok(reachable.length > 0);
  for (const route of full.routeRegistry) {
    if (route.auth === 'pairingCode') continue;
    for (const name of [route.requestSchema, route.responseSchema]) {
      if (name && name !== 'binary') assert.ok(Object.hasOwn(web.schemas, name), route.operationId + ': ' + name);
    }
  }
  for (const fixture of reachable) assert.equal(web.assertContract(fixture.schema, fixture.value), fixture.value, fixture.name);
  for (const fixture of fixtures.invalid) assert.throws(() => web.assertContract(fixture.schema, fixture.value), undefined, fixture.name);
  for (const name of ['ExecutionSubmit', 'DeviceEnvelope', 'ConnectorWelcome'] as const) {
    assert.ok(Object.hasOwn(full.schemas, name));
    assert.ok(!Object.hasOwn(web.schemas, name));
    assert.throws(() => web.assertContract(name, {}), /Unknown web contract schema/);
  }
});

test('bounded nested mutations agree with the full producer validators', () => {
  fc.assert(fc.property(fc.constantFrom(...reachable), fc.nat(), fc.jsonValue({ maxDepth: 3 }), (fixture, index, replacement) => {
    const value = structuredClone(fixture.value);
    const slots: { object: Record<string, unknown>; key: string }[] = [];
    function visit(value: unknown): void {
      if (!value || typeof value !== 'object') return;
      for (const [key, item] of Object.entries(value)) {
        slots.push({ object: value as Record<string, unknown>, key });
        visit(item);
      }
    }
    visit(value);
    const slot = slots[index % slots.length];
    if (!slot) return;
    slot.object[slot.key] = replacement;
    assert.equal(accepts(web.assertContract, fixture.schema, value), accepts(full.assertContract, fixture.schema, value), fixture.name);
    delete slot.object[slot.key];
    assert.equal(accepts(web.assertContract, fixture.schema, value), accepts(full.assertContract, fixture.schema, value), fixture.name);
  }), { seed: 20261007, numRuns: 180 });
});

test('unknown nested fields remain strict while compatible responses retain additions', () => {
  fc.assert(fc.property(fc.constantFrom(...reachable), fc.nat(), (fixture, index) => {
    const value = structuredClone(fixture.value);
    const objects: Record<string, unknown>[] = [];
    function visit(value: unknown): void {
      if (!value || typeof value !== 'object') return;
      if (!Array.isArray(value)) objects.push(value as Record<string, unknown>);
      for (const item of Object.values(value)) visit(item);
    }
    visit(value);
    const object = objects[index % objects.length];
    if (!object) return;
    object.futureField = { bounded: true };
    assert.equal(accepts(web.assertContract, fixture.schema, value), accepts(full.assertContract, fixture.schema, value), fixture.name);
    assert.equal(accepts(web.assertResponse, fixture.schema, value), accepts(full.assertResponse, fixture.schema, value), fixture.name);
  }), { seed: 20261008, numRuns: 180 });
});

test('browser export graph contains only web consumer validators; Node keeps both full sets', async () => {
  for (const [platform, entry] of [['browser', '@aimo/contracts/web'], ['browser', '@aimo/contracts/events'], ['node', '@aimo/contracts'], ['node', '@aimo/contracts/executor']] as const) {
    const result = await build({ stdin: { contents: `export * from '${entry}';`, resolveDir: process.cwd() }, platform, bundle: true, format: 'esm', write: false, metafile: true, logLevel: 'silent' });
    const inputs = Object.keys(result.metafile!.inputs).join('\n');
    if (platform === 'browser') {
      assert.match(inputs, /web-consumer-validators\.js/);
      assert.doesNotMatch(inputs, /generated\/(?:producer-validators|consumer-validators|schema)\.js/);
      assert.doesNotMatch(inputs, /ajv\/dist\/(?:core|compile)/);
    } else {
      assert.match(inputs, /generated\/producer-validators\.js/);
      assert.match(inputs, /generated\/consumer-validators\.js/);
    }
  }
});

test('web capabilities omit executable profiles while executor catalogs retain them', () => {
  assert.ok(Object.hasOwn(full.schemas.CapabilityCatalog.properties, 'executableProfile'));
  assert.ok(!Object.hasOwn(web.schemas.WebCapabilityCatalog.properties, 'executableProfile'));
  for (const name of ['CapabilityCatalog', 'CapabilityProfileSemantics', 'CapabilityProfileEvidence'] as const) assert.ok(!Object.hasOwn(web.schemas, name), name);
  const fixture = fixtures.valid.find(fixture => fixture.schema === 'WebCapabilityCatalog')!;
  assert.equal(web.assertContract('WebCapabilityCatalog', fixture.value), fixture.value);
  assert.throws(() => web.assertContract('WebCapabilityCatalog', { ...(fixture.value as object), executableProfile: {} }));
});
