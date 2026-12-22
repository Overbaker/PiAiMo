// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { completionGate, ReviewObligationsDoc } from '../src/index.js';
import { ctx, obligation, runtime } from './helpers.js';

for (const codemode of [false, true]) it(`completion declaration reaches the real core through the advisory wrapper (${codemode ? 'codemode' : 'direct'})`, async t => {
  const f = await runtime();
  try {
    const native = f.core.tools!.find(tool => tool.name === 'aimo_complete')!;
    const execute = native.execute;
    const forwarded: unknown[] = [];
    t.mock.method(native, 'execute', (...args: Parameters<typeof execute>) => { forwarded.push(args[0]); return execute(...args); });
    const args = { summary: 'Two draft cards await human confirmation.', deliverables: [], deliverable: 'cards', expected: 2 };
    const result = codemode
      ? await f.call('codemode', { code: `text(await tools.aimo_complete(${JSON.stringify(args)}));` })
      : await f.call('aimo_complete', args);
    assert.equal(result.isError, false, JSON.stringify(result));
    assert.equal(f.deliveries, 1);
    assert.deepEqual(forwarded, [args]);
    assert.equal(f.reviewer.state.callCount, 0);
  } finally { await f.close(); }
});

it('completion declaration keeps the review requirement and records a reasoned waiver before forwarding core arguments', async t => {
  const f = await runtime();
  try {
    const value = obligation(); value.status = 'pending'; value.verdict = null; await f.seed(value);
    const native = f.core.tools!.find(tool => tool.name === 'aimo_complete')!;
    const execute = native.execute;
    const forwarded: unknown[] = [];
    t.mock.method(native, 'execute', (...args: Parameters<typeof execute>) => { forwarded.push(args[0]); return execute(...args); });
    const args = { summary: 'One proposal awaits confirmation.', deliverables: [], deliverable: 'cards', expected: 1 };
    const refused = await f.call('aimo_complete', args);
    assert.equal(refused.isError, true); assert.equal(f.deliveries, 0); assert.deepEqual(forwarded, []);
    const result = await f.call('aimo_complete', { ...args, waive: [{ obligationId: 'appearance', reason: '  Client accepted this proposal.  ' }] });
    assert.equal(result.isError, false, JSON.stringify(result)); assert.equal(f.deliveries, 1);
    assert.deepEqual(forwarded, [args]);
    const current = (await f.harness.snapshot(ReviewObligationsDoc, f.root.id, ctx))!.obligations.appearance!;
    assert.equal(current.waiver!.reason, 'Client accepted this proposal.');
    assert.equal(current.waiver!.actor, 'parent:principal:call-2');
    assert.deepEqual(current.waiver!.basis, current.basis); assert(Number.isFinite(Date.parse(current.waiver!.at)));
    assert.equal(f.reviewer.state.callCount, 0);
  } finally { await f.close(); }
});

it('the composed SDK schema still rejects unknown fields, invalid declarations and missing native required fields before waiver or delivery effects', async () => {
  const f = await runtime();
  try {
    const value = obligation(); value.status = 'pending'; value.verdict = null; await f.seed(value);
    const args = { summary: 'Draft card.', deliverables: [], deliverable: 'cards', expected: 1,
      waive: [{ obligationId: 'appearance', reason: 'Client accepted.' }] };
    const invalid = [
      { ...args, forged: true },
      { ...args, waive: [{ ...args.waive[0]!, forged: true }] },
      { ...args, expected: 0 },
      { ...args, deliverable: 'preview' },
      { deliverables: args.deliverables, waive: args.waive },
      { summary: args.summary, waive: args.waive },
    ];
    for (const input of invalid) {
      const result = await f.call('aimo_complete', input);
      assert.equal(result.isError, true, JSON.stringify(input));
      assert.equal(f.deliveries, 0);
      assert.equal((await f.harness.snapshot(ReviewObligationsDoc, f.root.id, ctx))!.obligations.appearance!.waiver, null);
    }
  } finally { await f.close(); }
});

it('the wrapper retains native schema descriptors, hidden TypeBox and symbol metadata, required fields and child schema identities', async () => {
  const f = await runtime();
  try {
    const native = f.core.tools!.find(tool => tool.name === 'aimo_complete')!;
    const marker = Symbol('native schema metadata'), metadata = { version: 1 };
    const parameters = Object.create(Object.getPrototypeOf(native.parameters), {
      ...Object.getOwnPropertyDescriptors(native.parameters),
      [marker]: { value: metadata, enumerable: false },
      title: { value: 'Native completion contract', enumerable: true },
    });
    const wrapped = completionGate(f.host).wrap({ ...native, parameters });
    const result = wrapped.parameters as typeof parameters;
    for (const key of Reflect.ownKeys(parameters).filter(key => key !== 'properties')) {
      assert.deepEqual(Object.getOwnPropertyDescriptor(result, key), Object.getOwnPropertyDescriptor(parameters, key));
    }
    assert.equal(result[marker], metadata);
    assert.equal(result.required, parameters.required);
    assert.equal(result.additionalProperties, false);
    for (const [key, schema] of Object.entries(parameters.properties)) assert.equal(result.properties[key], schema);
    assert.ok(result.properties.waive);
    assert.equal(Object.hasOwn(parameters.properties, 'waive'), false);
  } finally { await f.close(); }
});
