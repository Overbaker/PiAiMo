// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fc from 'fast-check';
import { canonicalJson, type CapabilityCatalog, type OperationCapability } from '@aimo/contracts';
import { catalogPolicyIdentity } from '../src/host/catalog-policy.js';
import {
  CATALOG_SEMANTIC_FIELDS, OPERATION_SEMANTIC_FIELDS, CatalogCache,
  capabilityProfileKey, catalogHash, isCompatible, normalizeCatalog, normalizeLegacyCatalog, HASH_SCHEMA_VERSION,
} from '../src/host/catalog.js';

const schema = fc.record({
  type: fc.constant('object'),
  properties: fc.record({ value: fc.record({ type: fc.constantFrom('string', 'number', 'boolean') }) }),
  additionalProperties: fc.boolean(),
  required: fc.constant<string[]>(['value']),
});
const operation: fc.Arbitrary<OperationCapability> = fc.record({
  name: fc.string({ minLength: 1, maxLength: 16 }),
  version: fc.string({ minLength: 1, maxLength: 8 }),
  source: fc.constantFrom('host', 'router'),
  targetKind: fc.constantFrom('Rhino', 'Grasshopper', 'Any'),
  scope: fc.constantFrom('Host', 'RhinoDocument', 'GhDocument', 'GhComponent'),
  parameterSchema: schema,
  resultSchema: fc.option(schema, { nil: undefined }),
  mutability: fc.option(fc.constantFrom('read_only', 'mutating', 'unknown'), { nil: undefined }),
  fileParameterPointers: fc.uniqueArray(fc.constantFrom('/Path', '/Input', '/Nested/File')),
  description: fc.string({ maxLength: 30 }),
});
const catalog: fc.Arbitrary<CapabilityCatalog> = fc.record({
  deviceId: fc.uuid(),
  catalogHash: fc.constant('sha256:' + '0'.repeat(64)),
  observedAt: fc.constant('2026-10-07T00:00:00.000Z'),
  completeness: fc.constantFrom('complete', 'partial', 'unknown'),
  routerStatus: fc.constantFrom('Ready', 'Unknown', 'NotAdvertised'),
  hostStatus: fc.constantFrom('Ready', 'Unknown', 'NotAdvertised'),
  operations: fc.uniqueArray(operation, { minLength: 1, maxLength: 8, selector: item => canonicalJson([item.name, item.version]) }),
  codeLanes: fc.uniqueArray(fc.constantFrom('CSharpCode', 'GhCode', 'CSharpCodePackage')),
  supportsHostContinuation: fc.constant(false),
});

function permute<T>(values: readonly T[], seed: number): T[] {
  const result = [...values];
  let state = seed >>> 0;
  for (let i = result.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

function reorderKeys<T>(value: T, seed: number): T {
  if (Array.isArray(value)) return value.map((item, index) => reorderKeys(item, seed + index + 1)) as T;
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(permute(Object.entries(value), seed)
    .map(([key, item], index) => [key, reorderKeys(item, seed + index + 1)])) as T;
}

function fixture(): CapabilityCatalog {
  return {
    deviceId: 'device', catalogHash: 'sha256:' + 'a'.repeat(64),
    observedAt: null, completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready',
    supportsHostContinuation: false, codeLanes: ['GhCode', 'CSharpCode'],
    operations: [{
      source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', name: 'save', version: '1',
      parameterSchema: { type: 'object', properties: { Path: { type: 'string' } } },
      resultSchema: { type: 'object' }, fileParameterPointers: ['/Path'], description: 'Save a document.',
    }],
  };
}

test('normalization retains exactly the typed allow-list and defaults missing mutability to write', () => {
  const input = fixture();
  const normalized = normalizeCatalog(input);
  assert.deepEqual(Object.keys(normalized).sort(), CATALOG_SEMANTIC_FIELDS.filter(field => field !== 'executableProfile').sort());
  assert.deepEqual(Object.keys(normalized.operations[0]!).sort(), [...OPERATION_SEMANTIC_FIELDS].sort());
  assert.deepEqual(normalized, {
    operations: [{
      source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', name: 'save', version: '1',
      parameterSchema: input.operations[0]!.parameterSchema, resultSchema: { type: 'object' },
      fileParameterPointers: ['/Path'], mutability: 'write',
    }],
    codeLanes: ['CSharpCode', 'GhCode'], supportsHostContinuation: false,
  });
  assert.deepEqual(input, fixture());
  normalized.operations[0]!.parameterSchema.type = 'changed';
  assert.equal(input.operations[0]!.parameterSchema.type, 'object');
});

test('optional absent schemas and explicit undefined normalize identically', () => {
  const input = fixture();
  delete input.operations[0]!.resultSchema;
  const equivalent = structuredClone(input);
  equivalent.operations[0]!.resultSchema = undefined;
  equivalent.operations[0]!.mutability = undefined;
  assert.equal(catalogHash(input), catalogHash(equivalent));
  assert.equal('resultSchema' in normalizeCatalog(input).operations[0]!, false);
});

test('operations sort by exact name then exact version, with deterministic duplicate ordering', () => {
  const base = fixture().operations[0]!;
  const input = fixture();
  input.operations = [
    { ...base, name: 'z', version: '1' }, { ...base, name: 'a', version: '2' },
    { ...base, name: 'a', version: '10' }, { ...base, name: 'a', version: '1' },
  ];
  assert.deepEqual(normalizeCatalog(input).operations.map(item => [item.name, item.version]),
    [['a', '1'], ['a', '10'], ['a', '2'], ['z', '1']]);
  input.operations.push({ ...base, name: 'a', version: '1', scope: 'Host' });
  assert.equal(catalogHash(input), catalogHash({ ...input, operations: [...input.operations].reverse() }));
});

test('catalog hash is SHA-256 of the canonical normalized value', () => {
  const input = fixture();
  assert.equal(catalogHash(input), 'sha256:' + createHash('sha256')
    .update(canonicalJson({ hashSchemaVersion: HASH_SCHEMA_VERSION, catalog: normalizeCatalog(input), policies: catalogPolicyIdentity() }), 'utf8').digest('hex'));
  assert.match(catalogHash(input), /^sha256:[0-9a-f]{64}$/);
});

test('P22: key, operation, lane and binding ordering and excluded observations do not affect hashes', () => {
  fc.assert(fc.property(catalog, fc.integer(), fc.uuid(), fc.string({ maxLength: 40 }),
    fc.constantFrom('complete', 'partial', 'unknown'), fc.constantFrom('Ready', 'Unknown', 'NotAdvertised'),
    (input, seed, deviceId, observation, completeness, status) => {
      const before = JSON.stringify(input);
      const reordered = reorderKeys({
        ...input, deviceId, catalogHash: observation, observedAt: observation, completeness,
        routerStatus: status, hostStatus: status, documentId: observation, componentId: observation,
        generation: seed, connectionEpoch: observation, readiness: status, selectedOperationName: observation,
        runtimeEnvironments: [{ hostInstanceId: deviceId, observedAt: observation, runtime: observation,
          runtimeVersion: observation, complete: false, assemblies: [{ name: observation, version: observation }] }],
        operations: permute(input.operations, seed).map(item => ({
          ...item, description: observation, documentId: observation, componentId: observation,
          generation: seed, connectionEpoch: observation, observedAt: observation, status,
          fileParameterPointers: permute(item.fileParameterPointers, seed),
        })),
        codeLanes: permute(input.codeLanes, seed),
      }, seed);
      assert.equal(catalogHash(reordered), catalogHash(input));
      assert.equal(JSON.stringify(input), before);
    }), { seed: 20261007, numRuns: 150 });
});

const operationMutations = {
  source: (item: OperationCapability) => { item.source = item.source === 'host' ? 'router' : 'host'; },
  targetKind: (item: OperationCapability) => { item.targetKind = item.targetKind === 'Rhino' ? 'Grasshopper' : 'Rhino'; },
  scope: (item: OperationCapability) => { item.scope = item.scope === 'Host' ? 'RhinoDocument' : 'Host'; },
  name: (item: OperationCapability) => { item.name += '-changed'; },
  version: (item: OperationCapability) => { item.version += '-changed'; },
  parameterSchema: (item: OperationCapability) => { item.parameterSchema.additionalProperties = !item.parameterSchema.additionalProperties; },
  resultSchema: (item: OperationCapability) => {
    item.resultSchema = item.resultSchema === undefined ? {} : { ...item.resultSchema, additionalProperties: !item.resultSchema.additionalProperties };
  },
  mutability: (item: OperationCapability) => { item.mutability = item.mutability === 'read_only' ? 'mutating' : 'read_only'; },
  fileParameterPointers: (item: OperationCapability) => { item.fileParameterPointers.push('/Changed'); },
} satisfies Record<typeof OPERATION_SEMANTIC_FIELDS[number], (item: OperationCapability) => void>;

test('P22: mutating each included operation field, operation membership or code lanes changes the hash', () => {
  fc.assert(fc.property(catalog, input => {
    const originalHash = catalogHash(input);
    for (const [field, mutate] of Object.entries(operationMutations)) {
      const changed = structuredClone(input);
      mutate(changed.operations[0]!);
      assert.notEqual(catalogHash(changed), originalHash, field);
    }
    const operationsChanged = structuredClone(input);
    operationsChanged.operations.pop();
    assert.notEqual(catalogHash(operationsChanged), originalHash, 'operations');
    const lanesChanged = structuredClone(input);
    if (lanesChanged.codeLanes.includes('GhCode')) lanesChanged.codeLanes = lanesChanged.codeLanes.filter(lane => lane !== 'GhCode');
    else lanesChanged.codeLanes.push('GhCode');
    assert.notEqual(catalogHash(lanesChanged), originalHash, 'codeLanes');
  }), { seed: 220041, numRuns: 150 });
});

test('transport continuation metadata participates in the hash', () => {
  const input = fixture();
  const extended = { ...input, supportsHostContinuation: true } as unknown as CapabilityCatalog;
  assert.notEqual(catalogHash(extended), catalogHash(input));
});

const profile = {
  hostManifestFingerprint: 'host-and-plugins-v1', connectorPolicyVersion: '1', routerProtocol: 'aimo/v1',
  routerFeatures: ['execute', 'artifacts', 'cancel'],
};

test('profile key sorts router features and ignores object insertion order and unknown metadata', () => {
  fc.assert(fc.property(fc.integer(), seed => {
    assert.equal(capabilityProfileKey(reorderKeys({ ...profile, routerFeatures: permute(profile.routerFeatures, seed),
      observedAt: seed }, seed)), capabilityProfileKey(profile));
  }), { seed: 220042, numRuns: 100 });
  assert.match(capabilityProfileKey(profile), /^sha256:[0-9a-f]{64}$/);
});

test('each capability profile dimension separates cache keys', () => {
  for (const field of ['hostManifestFingerprint', 'connectorPolicyVersion', 'routerProtocol'] as const) {
    assert.notEqual(capabilityProfileKey({ ...profile, [field]: profile[field] + '-changed' }), capabilityProfileKey(profile), field);
  }
  assert.notEqual(capabilityProfileKey({ ...profile, routerFeatures: [...profile.routerFeatures, 'new-feature'] }), capabilityProfileKey(profile));
  assert.notEqual(capabilityProfileKey({ ...profile, hostManifestFingerprint: 'a:b', connectorPolicyVersion: 'c' }),
    capabilityProfileKey({ ...profile, hostManifestFingerprint: 'a', connectorPolicyVersion: 'b:c' }));
});

test('cache put returns a new cache and get isolates entries from callers', () => {
  const empty = new CatalogCache(), key = capabilityProfileKey(profile), input = fixture();
  assert.equal(empty.get(key), undefined);
  const first = empty.put(key, input);
  assert.equal(empty.get(key), undefined);
  assert.deepEqual(first.get(key), { catalog: normalizeCatalog(input), catalogHash: catalogHash(input) });
  const expected = first.get(key)!;
  input.operations[0]!.parameterSchema.type = 'caller-input-change';
  const retrieved = first.get(key)!;
  retrieved.catalog.operations[0]!.parameterSchema.type = 'caller-output-change';
  retrieved.catalog.operations.length = 0;
  assert.deepEqual(first.get(key), expected);
  const otherKey = capabilityProfileKey({ ...profile, connectorPolicyVersion: '2' });
  const second = first.put(otherKey, input);
  assert.deepEqual(second.get(key), expected);
  assert.equal(first.get(otherKey), undefined);
  const replaced = second.put(key, input);
  assert.equal(replaced.get(key)!.catalogHash, catalogHash(input));
  assert.deepEqual(second.get(key), expected);
});

test('compatibility requires exact equality of snapshot and installed catalog hashes', () => {
  const input = fixture(), hash = catalogHash(input);
  assert.equal(isCompatible(hash, catalogHash({ ...input, deviceId: 'reconnected' })), true);
  input.operations[0]!.version = '2';
  assert.equal(isCompatible(hash, catalogHash(input)), false);
  assert.equal(isCompatible(hash.toUpperCase(), hash), false);
});

test('execution-identical operations collapse only when their normalized semantics agree', () => {
  const input = fixture(), before = catalogHash(input);
  input.operations.push({ ...structuredClone(input.operations[0]!), description: 'Different display text' });
  assert.equal(normalizeCatalog(input).operations.length, 1); assert.equal(catalogHash(input), before);
  assert.equal(normalizeLegacyCatalog(input).operations.length, 2);
  assert.equal(catalogHash(input, 1), 'sha256:' + createHash('sha256').update(canonicalJson(normalizeLegacyCatalog(input))).digest('hex'));
  for (const field of ['source', 'targetKind', 'scope', 'name', 'version'] as const) {
    const distinct = structuredClone(input); operationMutations[field](distinct.operations[1]!);
    assert.equal(normalizeCatalog(distinct).operations.length, 2);
  }
});

test('conflicting duplicates are rejected before hashing or caching while legacy hashes remain readable', () => {
  fc.assert(fc.property(catalog, input => {
    const duplicate = structuredClone(input.operations[0]!);
    duplicate.parameterSchema = { ...duplicate.parameterSchema, additionalProperties: !duplicate.parameterSchema.additionalProperties };
    input.operations.push(duplicate);
    assert.throws(() => normalizeCatalog(input), /Conflicting operation capabilities/);
    assert.throws(() => catalogHash(input), /Conflicting operation capabilities/);
    assert.throws(() => new CatalogCache().put('profile', input), /Conflicting operation capabilities/);
    assert.match(catalogHash(input, 1), /^sha256:[0-9a-f]{64}$/);
  }), { numRuns: 60, seed: 20261012 });
});
