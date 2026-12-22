// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { assertContract, assertResponse, assertSchema } from '../src/index.js';
import type { ExecutionResult, ProductEvent, RunReceipt } from '../src/index.js';

const fixtures = JSON.parse(await readFile(new URL('../protocol/fixtures.json', import.meta.url), 'utf8')) as { valid: { name: string; value: unknown }[] };
const receipt = fixtures.valid.find((fixture) => fixture.name === 'H1-accepted-not-executed')!.value as RunReceipt;
const result = fixtures.valid.find((fixture) => fixture.name === 'H5-router-local-no-host')!.value as ExecutionResult;

test('response consumers tolerate same-major optional fields, strict producers continue to reject them', () => {
  const extended = { ...receipt, optionalFutureLabel: 'accepted' };
  assert.equal(assertResponse('RunReceipt', extended), extended);
  assert.throws(() => assertContract('RunReceipt', extended));
  assert.throws(() => assertResponse('RunReceipt', { ...extended, phase: 'terminal', outcome: null }));
  assert.throws(() => assertResponse('RunReceipt', { ...extended, runId: undefined }));
});

test('consumer compatibility preserves nested state checks and does not weaken commands', () => {
  const extended = { ...result, optionalResultLabel: 'new', snapshot: { ...result.snapshot, optionalEvidenceLabel: 'new' }, report: { ...result.report, optionalReportLabel: 'new' } };
  assert.equal(assertResponse('ExecutionResult', extended), extended);
  assert.throws(() => assertResponse('ExecutionResult', { ...extended, snapshot: { ...extended.snapshot, outcome: 'cancelled' } }));
  const submit = fixtures.valid.find((fixture) => fixture.name === 'H4-execution-submit')!.value as Record<string, unknown>;
  assert.throws(() => assertResponse('ExecutionSubmit', { ...submit, actorOverride: 'other' }));
  assert.throws(() => assertResponse('DeviceEnvelope', { schemaVersion: 'aimo/v1', commandId: 'command.one', connectionEpoch: 'epoch.one', sentAt: '2026-09-05T12:00:00.000Z', kind: 'execution.futureCommand', payload: {} }));
});

test('optional response extensions remain bounded JSON and cannot inject object prototypes', () => {
  assert.throws(() => assertResponse('RunReceipt', { ...receipt, optional: NaN }));
  const extended = JSON.parse(JSON.stringify(receipt).replace(/}$/, ',"__proto__":{"admin":true}}')) as unknown;
  assert.throws(() => assertResponse('RunReceipt', extended));
});

test('known event extensions are compatible, unknown event types are rejected for explicit resync', () => {
  const event = fixtures.valid.find((fixture) => fixture.name === 'H7-event-replay')!.value as ProductEvent;
  assert.doesNotThrow(() => assertResponse('ProductEvent', { ...event, optionalServerBuild: '1.1.0', payload: { ...event.payload, optionalFutureLabel: 'new' } }));
  assert.throws(() => assertResponse('ProductEvent', { ...event, type: 'run.futureEvent' }));
  assert.throws(() => assertResponse('ProductEvent', { ...event, runId: 'run.other' }));
});

test('truncated effects preserve the existing empty-list wire contract and exact counts', () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const effects = { createdCount: 500, deletedCount: 0, createdIds: [], deletedIds: [], createdIdsTruncated: true, deletedIdsTruncated: false };
  assert.doesNotThrow(() => assertContract('ReportSummary', { ...result.report, effects }));
  assert.throws(() => assertContract('ReportSummary', { ...result.report, effects: { ...effects, createdIds: [id] } }));
  assert.throws(() => assertContract('ReportSummary', { ...result.report, effects: { ...effects, createdIdsTruncated: false } }));
});

test('actual bare 2020-12 catalogs keep constraints and unsupported dialects fail explicitly', () => {
  const bare = { type: 'object', properties: { Size: { type: 'integer' }, Name: { type: 'string' } }, required: ['Size'], additionalProperties: false };
  assert.doesNotThrow(() => assertSchema(bare, { Size: 2, Name: 'Box' }));
  const draft07 = { $schema: 'http://json-schema.org/draft-07/schema#', type: 'array', items: [{ type: 'string' }, { type: 'integer' }], additionalItems: false, minItems: 2 };
  // AiMo.Common/Operations/OperationSchema.cs defines the supported 2020-12 surface.
  assert.throws(() => assertSchema(draft07, ['box', 2]));
  assert.throws(() => assertSchema(draft07, ['box', 'wrong']));
  assert.throws(() => assertSchema(draft07, ['box', 2, 3]));
  assert.throws(() => assertSchema({ ...draft07, unknownRequiredPolicy: true }, ['box', 2]));
  assert.throws(() => assertSchema({ $schema: 'https://example.invalid/future-schema', type: 'object' }, {}));
});
