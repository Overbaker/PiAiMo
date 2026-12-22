// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { validatorProvenance } from '../src/generated/validator-provenance.js';
import { assertContract, assertResponse } from '../src/index.js';

test('browser and Node protocol entries preserve fixture semantics with string code generation disabled', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const script = `
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    const web = await import(${JSON.stringify(new URL('../dist/web.js', import.meta.url).href)});
    const events = await import(${JSON.stringify(new URL('../dist/events.js', import.meta.url).href)});
    const node = await import(${JSON.stringify(new URL('../dist/index.js', import.meta.url).href)});
    const fixtures = JSON.parse(readFileSync(${JSON.stringify(fileURLToPath(new URL('../protocol/fixtures.json', import.meta.url)))}, 'utf8'));
    assert.notEqual(web.assertContract, node.assertContract);
    assert.equal(events.assertResponse, node.assertResponse);
    assert.equal(typeof web.assertSchema, 'undefined');
    assert.equal(typeof node.assertSchema, 'function');
    for (const fixture of fixtures.valid) {
      if (Object.hasOwn(web.schemas, fixture.schema)) web.assertContract(fixture.schema, fixture.value);
      else assert.throws(() => web.assertContract(fixture.schema, fixture.value), /Unknown web contract schema/);
      events.assertResponse(fixture.schema, fixture.value);
    }
    for (const fixture of fixtures.invalid) assert.throws(() => web.assertContract(fixture.schema, fixture.value));
    const receipt = fixtures.valid.find(value => value.name === 'H1-accepted-not-executed').value;
    web.assertResponse('RunReceipt', {...receipt, optionalFutureField: true});
    assert.throws(() => web.assertContract('RunReceipt', {...receipt, optionalFutureField: true}));
    const result = fixtures.valid.find(value => value.name === 'H5-router-local-no-host').value;
    web.assertResponse('ExecutionResult', {...result, snapshot: {...result.snapshot, futureObservation: true}, report: {...result.report, futureLabel: 'compatible'}});
    assert.throws(() => web.assertResponse('ExecutionResult', {...result, snapshot: {...result.snapshot, outcome: 'cancelled'}}));
    for (const vector of fixtures.digestVectors) assert.equal(await node.executionDigest(vector.input), vector.expectedDigest);
    console.log('blocked-eval protocol fixtures passed');
  `;
  const child = spawnSync(process.execPath, ['--disallow-code-generation-from-strings', '--input-type=module', '-e', script], { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  assert.equal(child.status, 0, (child.stderr || child.stdout).slice(-3000));
  assert.match(child.stdout, /blocked-eval protocol fixtures passed/);
});

test('standalone validator provenance covers canonical schema, generator and both generated sources', async () => {
  const hash = (bytes: Uint8Array) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const schema = await readFile(new URL('../protocol/schema.json', import.meta.url));
  assert.equal(hash(schema), validatorProvenance.schemaHash);
  const generator = await readFile(new URL('../scripts/generate.mjs', import.meta.url));
  const standalone = await readFile(new URL('../scripts/standalone.mjs', import.meta.url));
  const boundary = await readFile(new URL('../scripts/web-boundary.mjs', import.meta.url));
  assert.equal(hash(Buffer.concat([generator, standalone, boundary])), validatorProvenance.generatorHash);
  assert.equal(hash(await readFile(new URL('../src/generated/producer-validators.ts', import.meta.url))), validatorProvenance.producerHash);
  assert.equal(hash(await readFile(new URL('../src/generated/consumer-validators.ts', import.meta.url))), validatorProvenance.consumerHash);
  assert.equal(hash(await readFile(new URL('../src/generated/web-consumer-validators.ts', import.meta.url))), validatorProvenance.webConsumerHash);
});

test('allOf response payload projections accept additions without weakening terminal state or identity', async () => {
  const fixtures = JSON.parse(await readFile(new URL('../protocol/fixtures.json', import.meta.url), 'utf8'));
  const accepted = fixtures.valid.find((fixture: { name: string }) => fixture.name === 'H7-event-replay').value;
  const finished = { ...accepted, type: 'run.finished', payload: { ...accepted.payload, phase: 'terminal', outcome: 'succeeded' } };
  assert.doesNotThrow(() => assertContract('ProductEvent', finished));
  const extended = { ...finished, futureEnvelopeLabel: 'compatible', payload: { ...finished.payload, futurePayloadLabel: 'compatible' } };
  assert.equal(assertResponse('ProductEvent', extended), extended);
  assert.throws(() => assertContract('ProductEvent', extended));
  assert.throws(() => assertResponse('ProductEvent', { ...extended, payload: { ...extended.payload, phase: 'running', outcome: null } }));
  assert.throws(() => assertResponse('ProductEvent', { ...extended, payload: { ...extended.payload, runId: 'different-run' } }));
});
