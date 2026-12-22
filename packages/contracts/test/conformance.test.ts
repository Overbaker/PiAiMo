// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 1.3: the H1–H7 conformance registry is complete, every named entry point exists, and the
// shared semantic checker accepts the fixed cases and rejects every injected violation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { ConformanceViolation, checkConformance, checkExecutionStream, handoffSemantics, mergePatch, semanticViolations } from '../src/conformance.js';
import type { HandoffSemantics } from '../src/conformance.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
type Evidence = { file: string; test: string; runner?: string };
type Sample = { fixtures: string[]; cases?: string[]; provider: Evidence[]; consumer: Evidence[]; note?: string };
type Case = { name: string; sample: string; schema: string; value?: unknown; fixture?: string; patch?: unknown; expect: Partial<HandoffSemantics> };
type Violation = { name: string; case: string; reason: string; value?: unknown; patch?: unknown };
const registry = JSON.parse(readFileSync(new URL('../protocol/conformance.json', import.meta.url), 'utf8')) as {
  schemaVersion: string; handoffs: Record<string, { provider: string; consumer: string; samples: Record<string, Sample> }>; cases: Case[]; violations: Violation[];
};
const fixtures = JSON.parse(readFileSync(new URL('../protocol/fixtures.json', import.meta.url), 'utf8')) as { valid: Array<{ name: string; schema: string; value: unknown }>; invalid: Array<{ name: string }> };
const fixtureValue = (name: string) => { const found = fixtures.valid.find(fixture => fixture.name === name); assert.ok(found, 'unknown valid fixture ' + name); return found.value; };
const caseValue = (entry: Case): unknown => {
  const base = entry.fixture ? fixtureValue(entry.fixture) : entry.value;
  return entry.patch ? mergePatch(base, entry.patch) : structuredClone(base);
};
const samples = Object.entries(registry.handoffs).flatMap(([handoff, entry]) => Object.entries(entry.samples).map(([name, sample]) => ({ handoff, name, sample })));

/** CONTRACTS.md stays the naming authority. */
function contractSampleNames(): string[] | null {
  const path = join(root, 'docs/contracts/CONTRACTS.md');
  if (!existsSync(path)) return null;
  return [...readFileSync(path, 'utf8').matchAll(/^双方验收：(.+)$/gm)].flatMap(match => match[1]!.split(/[、。]/).map(name => name.trim()).filter(name => /^H[1-7]-/.test(name)));
}

test('registry names exactly the CONTRACTS.md named samples, grouped under their own H number', t => {
  assert.equal(registry.schemaVersion, 'aimo/conformance/v1');
  const names = contractSampleNames();
  if (!names) { t.skip('CONTRACTS.md is not present in this checkout'); return; }
  assert.equal(names.length, 58);
  assert.deepEqual(samples.map(entry => entry.name).sort(), [...names].sort());
  for (const entry of samples) assert.equal(entry.name.split('-')[0], entry.handoff, entry.name + ' is registered under ' + entry.handoff);
});

test('every sample has provider and consumer entry points that exist verbatim in the repository', () => {
  const files = new Map<string, string>();
  const read = (file: string) => { if (!files.has(file)) { const path = join(root, file); assert.ok(existsSync(path), 'missing evidence file ' + file); files.set(file, readFileSync(path, 'utf8')); } return files.get(file)!; };
  for (const { name, sample } of samples) {
    assert.ok(sample.provider.length > 0, name + ' has no provider entry point');
    assert.ok(sample.consumer.length > 0, name + ' has no consumer entry point');
    for (const evidence of [...sample.provider, ...sample.consumer]) {
      assert.ok(evidence.test.trim().length >= 12, name + ' evidence title is too vague');
      assert.ok(read(evidence.file).includes(evidence.test), `${name}: '${evidence.test}' is not in ${evidence.file}`);
      if (evidence.runner) assert.equal(evidence.runner, 'dotnet');
      else assert.match(evidence.file, /\.test\.ts$/, name + ' TypeScript evidence must be a test file');
    }
  }
});

test('every referenced fixture and case exists; every case names a registered sample', () => {
  const fixtureNames = new Set([...fixtures.valid, ...fixtures.invalid].map(fixture => fixture.name));
  const caseNames = new Set(registry.cases.map(entry => entry.name));
  assert.equal(caseNames.size, registry.cases.length, 'case names are unique');
  for (const { name, sample } of samples) {
    for (const fixture of sample.fixtures) assert.ok(fixtureNames.has(fixture), `${name}: unknown fixture ${fixture}`);
    for (const entry of sample.cases ?? []) assert.ok(caseNames.has(entry), `${name}: unknown case ${entry}`);
  }
  const sampleNames = new Set(samples.map(entry => entry.name));
  for (const entry of registry.cases) {
    assert.ok(sampleNames.has(entry.sample), entry.name + ' names an unregistered sample');
    assert.ok(!!entry.fixture !== (entry.value !== undefined), entry.name + ' uses exactly one of fixture/value');
  }
});

for (const entry of registry.cases) test('conformance case ' + entry.name + ' has the shared meaning on every side', () => {
  const value = caseValue(entry);
  const semantics = checkConformance(entry.sample, entry.schema, value, entry.expect);
  // The same bytes parsed again (the "other side") must classify identically.
  assert.deepEqual(checkConformance(entry.sample, entry.schema, JSON.parse(JSON.stringify(value)), entry.expect), semantics);
});

for (const violation of registry.violations) test('injected violation ' + violation.name + ' is rejected', () => {
  const base = registry.cases.find(entry => entry.name === violation.case);
  assert.ok(base, violation.name + ' names an unknown case');
  const value = violation.value !== undefined ? violation.value : mergePatch(caseValue(base), violation.patch);
  // No case expectation: the schema or a universal meaning rule alone must catch it.
  assert.throws(() => checkConformance(base.sample, base.schema, value), ConformanceViolation, violation.reason);
});

test('meaning rules: receipts, ACKs and refusals are never terminal success', () => {
  const receipt = fixtureValue('H4-received-not-dispatched');
  assert.deepEqual(semanticViolations('DeviceEnvelope', receipt), []);
  assert.equal(handoffSemantics('DeviceEnvelope', receipt).terminal, false);
  const result = fixtureValue('H5-router-local-no-host') as Record<string, unknown>;
  assert.match(semanticViolations('ExecutionResult', { ...result, sourceEvidence: 'not_dispatched' }).join(), /Router evidence/);
  assert.match(semanticViolations('ExecutionResult', { ...result, report: null }).join(), /succeeded report/);
});

test('an execution stream may not report a Router-evidenced terminal before any dispatch', () => {
  const receipt = fixtureValue('H4-received-not-dispatched') as Record<string, any>;
  const result = fixtureValue('H4-raw-result-sanitized') as Record<string, any>;
  const intent = { ...receipt, kind: 'execution.snapshot', payload: { ...result.payload.snapshot, revision: 1, dispatchState: 'dispatch_intent', outcome: 'unknown', resultCompleteness: 'pending' } };
  assert.equal(checkExecutionStream('H4-received-not-dispatched', [receipt, intent, result]).at(-1)!.terminal, true);
  assert.throws(() => checkExecutionStream('H4-received-not-dispatched', [receipt, result]), /before any dispatch/);
});
