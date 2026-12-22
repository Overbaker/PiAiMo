// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { compactDiscovery, preflightContent } from '../src/pi.js';
import * as executionTools from '../src/execution-tools.js';
const { summarizeDiscovery } = executionTools;
import { recordDiagnostic, type RunMetrics } from '../src/workflow-metrics.js';

const rng = (seed: number) => () => (seed = seed * 16807 % 2147483647) / 2147483647;
test('4.1 selected identity and catalog have priority under generated budget pressure', () => {
  const random = rng(419);
  for (let i = 0; i < 80; i++) {
    const target = { kind: 'host_selector', deviceId: 'selected', hostInstanceId: 'host', scope: 'GhDocument', documentId: 'doc', targetKind: 'Grasshopper' };
    const names = Array.from({ length: 10 + Math.floor(random() * 900) }, (_, n) => 'operation_' + n).sort();
    const raw = { selectedTarget: target, selectedTargetRef: 'selected-ref', observations: [{ capabilities: { deviceId: 'selected', operations: names.map(name => ({ name })) } }], targetReferences: Array.from({ length: 32 }, () => ({ targetRef: 'x'.repeat(128), displayName: '大'.repeat(300) })) };
    const text = preflightContent('t', compactDiscovery(raw), { entries: Array.from({ length: 32 }, () => ({ label: '大'.repeat(160) })) }, []);
    const value = JSON.parse(text);
    assert.ok(text.length <= 4000);
    assert.equal(value.discovery.selectedTarget.deviceId, 'selected');
    assert.equal(value.discovery.selectedTargetRef, 'selected-ref');
    const listed = value.discovery.observations[0].operationNames;
    const marker = listed.at(-1)?.match(/^\+(\d+) more: call aimo_discover$/);
    assert.equal(listed.length - (marker ? 1 : 0) + Number(marker?.[1] ?? 0), names.length);
    assert.ok(listed.length > 10);
  }
});

test('4.2 reference pointers require a successful identical delivery in the current epoch', () => {
  const ledger = new executionTools.TargetReferenceDeliveryLedger();
  const random = rng(91); let epoch = 'a', revision = 0; let delivered = '';
  for (let i = 0; i < 160; i++) {
    const action = Math.floor(random() * 6);
    if (action === 0) { ledger.advance(); delivered = ''; }
    if (action === 1) { epoch += 'a'; delivered = ''; }
    if (action === 2) { revision++; delivered = ''; }
    const raw = { devices: [{ deviceId: 'a', connectionEpoch: epoch }, { deviceId: 'b' }], selectedTarget: { deviceId: 'a' }, targetDiscovery: { targetRef: 'r', capabilities: { deviceId: 'a' } }, targetReferences: [{ targetRef: 'r' + revision, target: { deviceId: 'a' } }, { targetRef: 'other', target: { deviceId: 'b' } }], observations: [] };
    const delivery = ledger.elide(summarizeDiscovery(raw));
    const value = delivery.value as any;
    if (value.targetReferencesUnchanged) assert.equal(delivered, epoch + ':' + revision);
    else assert.deepEqual(value.targetReferences.map((r: any) => r.target.deviceId), ['a']);
    if (action !== 3) { delivery.commit(); delivered = epoch + ':' + revision; }
  }
});

test('4.5 rejection projection survives replay, reordering and JSON restart', () => {
  for (let seed = 1; seed < 20; seed++) {
    const random = rng(seed); let metrics: RunMetrics = { modelTurns: 0, invalidToolCalls: 0 };
    const events = Array.from({ length: 20 }, (_, i) => ({ kind: 'tool' as const, requestId: 'request', toolCallId: 'call-' + i, name: 'aimo_execute', durationMs: 1, isError: true, source: 'cloud' as const, category: 'validation', code: 'execution_schema_mismatch' }));
    for (const event of [...events, ...events].sort(() => random() - .5)) { recordDiagnostic(metrics, event); metrics = JSON.parse(JSON.stringify(metrics)); }
    recordDiagnostic(metrics, { ...events[0]!, toolCallId: 'complete', name: 'aimo_complete', code: 'plan_incomplete' });
    assert.equal(metrics.invalidToolCalls, 20);
    assert.equal(metrics.schemaRejections, 20);
  }
});

test('4.5 examples use the current exact schema once per fingerprint and context epoch', async () => {
  const { InvalidCallExamples } = await import('../src/workflow-metrics.js');
  const examples = new InvalidCallExamples();
  const schema = { type: 'object', properties: { targetRef: { const: 'current' }, inputBindings: { type: 'array', items: {} }, operationOrCode: { oneOf: [{ type: 'object', properties: { kind: { const: 'operation' }, name: { const: 'query' }, version: { const: '1.0.0' }, parameters: { type: 'object', properties: {} } }, required: ['kind', 'name', 'version', 'parameters'] }] } }, required: ['targetRef', 'operationOrCode', 'inputBindings'] };
  for (let i = 0; i < 8; i++) {
    const event = { kind: 'tool' as const, requestId: 'r' + i, toolCallId: 'c', name: 'aimo_execute', isError: true, source: 'sdk' as const, durationMs: 0 };
    examples.record(event); examples.record(event); examples.completeTurn('r' + i);
    if (i < 7) assert.equal(examples.example(schema, 'fingerprint', 1), undefined);
  }
  const example = examples.example(schema, 'fingerprint', 1)!;
  assert.equal(example.arguments.targetRef, 'current');
  assert.ok(Buffer.byteLength(JSON.stringify(example)) <= 1024);
  assert.equal(examples.example(schema, 'fingerprint', 1), undefined);
  assert.ok(examples.example(schema, 'fingerprint', 2));
  assert.ok(examples.example(schema, 'changed', 2));
  for (let i = 0; i < 79; i++) examples.completeTurn('new-' + i);
  assert.equal(examples.example(schema, 'changed-again', 2), undefined);
});

test('4.2 production 69455bda replay: every targeted discovery with an unchanged delivered catalog fits 15000 characters', async () => {
  const { readFileSync } = await import('node:fs');
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/discovery-69455bda.json', import.meta.url), 'utf8'));
  const references = new executionTools.TargetReferenceDeliveryLedger(), catalogs = new executionTools.CatalogDeliveryLedger();
  // Restore catalog pointers to the complete observed catalog for replay through the current projector.
  const observed = new Map<string, any[]>();
  let checked = 0;
  for (const response of fixture.results) {
    const raw = structuredClone(response.discovery);
    for (const section of [...raw.observations, raw.targetDiscovery]) {
      const catalog = section.capabilities;
      if (catalog.operations) observed.set(catalog.catalogHash, catalog.operations);
      else if (observed.has(catalog.catalogHash)) { catalog.operations = observed.get(catalog.catalogHash); delete catalog.catalogUnchanged; delete catalog.operationsSameAs; }
    }
    // E12's measured bound assumes this exact target catalog is already delivered; reference sets may still change.
    const warm = catalogs.elide(summarizeDiscovery(raw)); warm.commit();
    const refs = references.elide(summarizeDiscovery(raw));
    const delivery = catalogs.elide(refs.value);
    const result = { ...response, discovery: delivery.value, ...(response.executionSchema ? { executionSchema: { ...response.executionSchema, aimo_execute: executionTools.compactExecutionSchema(response.executionSchema.aimo_execute) } } : {}) };
    assert.ok(JSON.stringify(result).length <= 15000, 'response ' + checked + ': ' + JSON.stringify(result).length);
    refs.commit(); delivery.commit(); checked++;
  }
  assert.equal(checked, 7);
});

test('4.2 untargeted discovery keeps one reference per device; inventories reuse reference identities', () => {
  const raw = { devices: [{ deviceId: 'a' }, { deviceId: 'b' }], observations: [], targetReferences: [1, 2, 3].flatMap(i => ['a', 'b'].map(deviceId => ({ targetRef: deviceId + i, target: { deviceId } }))) };
  const ledger = new executionTools.TargetReferenceDeliveryLedger();
  const result = ledger.elide(summarizeDiscovery(raw)).value as any;
  assert.equal(result.targetReferences.length, 2);
  assert.deepEqual(result.targetReferences.map((ref: any) => ref.target.deviceId), ['a', 'b']);
});

test('4.1 selected handle keeps device identity; preflight cannot deliver a D8 catalog receipt', () => {
  const catalogs = new executionTools.CatalogDeliveryLedger();
  const target = { kind: 'host_handle', deviceId: 'device', handle: 'opaque', metadata: { hostInstanceId: 'host', targetKind: 'Grasshopper', scope: 'GhComponent', documentId: 'doc', componentId: 'component' } };
  const raw = { selectedTarget: target, selectedTargetRef: 'selected', observations: [{ capabilities: { deviceId: 'device', catalogHash: 'hash', operations: [{ name: 'query' }] } }] };
  const parsed = JSON.parse(preflightContent('t', compactDiscovery(raw), {}, []));
  assert.equal(parsed.discovery.selectedTarget.deviceId, 'device');
  assert.equal(parsed.discovery.selectedTarget.componentId, 'component');
  assert.deepEqual((catalogs.elide(summarizeDiscovery(raw)).value as any).observations[0].capabilities.operations, [{ name: 'query' }]);
});

test('4.5 malformed completion arguments are schema rejections; completion gate refusals are separate', () => {
  const metrics: RunMetrics = { modelTurns: 0, invalidToolCalls: 0 };
  recordDiagnostic(metrics, { kind: 'tool', requestId: 'r', toolCallId: 'bad', name: 'aimo_complete', source: 'sdk', isError: true, durationMs: 0 });
  recordDiagnostic(metrics, { kind: 'tool', requestId: 'r', toolCallId: 'unmet', name: 'aimo_complete', source: 'cloud', category: 'validation', code: 'plan_incomplete', isError: true, durationMs: 0 });
  assert.equal(metrics.invalidToolCalls, 1);
  assert.equal(metrics.schemaRejections, 1);
});

test('4.2 compact schemas preserve named properties, literal values and validation decisions', () => {
  const operation = { type: 'object', properties: { description: { type: 'string', minLength: 100 }, title: { const: { description: 'literal', title: 'value' } } }, required: ['description', 'title'], additionalProperties: false };
  const schema = { type: 'object', properties: { a: operation, b: operation, c: operation }, required: ['a', 'b', 'c'], additionalProperties: false };
  const compact = executionTools.compactExecutionSchema(schema);
  assert.ok(JSON.stringify(compact).length < JSON.stringify(schema).length);
  const valid = { description: 'x'.repeat(100), title: { description: 'literal', title: 'value' } };
  for (const args of [{ a: valid, b: valid, c: valid }, { a: { ...valid, description: 'short' }, b: valid, c: valid }, { a: valid, b: valid, c: valid, extra: true }]) {
    const accepts = (s: Record<string, unknown>) => { try { executionTools.exactExecutionArguments('aimo_execute', s, args, false); return true; } catch { return false; } };
    assert.equal(accepts(schema), accepts(compact));
  }
});

test('4.2 shared reference defaults reconstruct every complete address without modifying the source', () => {
  const references = Array.from({ length: 30 }, (_, i) => ({ targetRef: 'ref-' + i, target: { kind: 'host_selector', deviceId: 'device', hostInstanceId: i < 20 ? 'host-a' : 'host-b', targetKind: i < 25 ? 'Grasshopper' : 'Rhino', scope: 'GhDocument', documentId: 'doc-' + i } }));
  const raw = { devices: [{ deviceId: 'device', connectionEpoch: 'epoch' }], observations: [], targetDiscovery: { capabilities: { deviceId: 'device' }, targetRef: 'ref-0' }, targetReferences: references };
  const before = JSON.stringify(raw);
  const result = new executionTools.TargetReferenceDeliveryLedger().elide(summarizeDiscovery(raw)).value as any;
  assert.ok(result.targetReferenceDefaults);
  assert.deepEqual(result.targetReferences.map((ref: any) => ({ ...ref, target: { ...result.targetReferenceDefaults[ref.target.kind], ...ref.target } })), references);
  assert.equal(JSON.stringify(raw), before);
});

test('4.5 exact examples support required UUID-pattern strings and exclusive numeric bounds', async () => {
  const { InvalidCallExamples } = await import('../src/workflow-metrics.js');
  const examples = new InvalidCallExamples();
  for (let i = 0; i < 8; i++) { examples.record({ kind: 'tool', requestId: 'r', toolCallId: 'c' + i, name: 'aimo_execute', source: 'sdk', isError: true, durationMs: 0 }); }
  examples.completeTurn('r');
  const schema = { type: 'object', properties: { identifier: { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' }, size: { type: 'integer', exclusiveMinimum: 3 } }, required: ['identifier', 'size'], additionalProperties: false };
  const example = examples.example(schema, 'pattern', 1);
  assert.ok(example);
  assert.doesNotThrow(() => executionTools.exactExecutionArguments('aimo_execute', schema, example.arguments, false));
});

test('4.1 a selected device beyond the compact inventory limit still gets its catalog', () => {
  const raw = { selectedTarget: { deviceId: 'device-40', kind: 'router_local' }, observations: Array.from({ length: 50 }, (_, i) => ({ capabilities: { deviceId: 'device-' + i, operations: [{ name: 'operation-' + i }] } })) };
  const value = JSON.parse(preflightContent('t', compactDiscovery(raw), {}, []));
  assert.deepEqual(value.discovery.observations[0].operationNames, ['operation-40']);
});

test('4.1 small selected preflights retain availability and working-set context after names', () => {
  const raw = { selectedTarget: { deviceId: 'a', kind: 'router_local' }, devices: [{ deviceId: 'a', connectionState: 'online' }], observations: [{ capabilities: { deviceId: 'a', completeness: 'complete', hostStatus: 'Ready', operations: [{ name: 'query' }] } }] };
  const value = JSON.parse(preflightContent('t', compactDiscovery(raw), { revision: 4, entries: [] }, []));
  assert.equal(value.discovery.observations[0].hostStatus, 'Ready');
  assert.equal(value.workingSet.revision, 4);
});
