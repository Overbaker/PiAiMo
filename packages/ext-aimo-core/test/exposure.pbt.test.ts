// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fc from 'fast-check';
import { createAimoCore, OperationExposure, projectExposure, searchExposure, deferredToolName } from '../src/index.js';
import { ctx, identity } from './helpers.js';
import { exposureFixture, snapshot } from './exposure-fixture.js';
import { textContent } from './durable-codemode-helpers.js';
import { createCodemodeTool } from '../src/codemode/index.js';

const id = 'host/Grasshopper/GhDocument/write@1';
const args = { parameters: { value: 3 }, expectedGeneration: 1 };

test('E1: randomized tiers and refreshed catalogs preserve admission arguments, identities and decisions', async () => {
  await fc.assert(fc.asyncProperty(fc.boolean(), fc.integer({ min: 1, max: 100 }), fc.integer({ min: 0, max: 4 }), fc.constantFrom(undefined, 'unauthorized', 'scope_forbidden', 'generation_basis_missing', 'schema_invalid'), async (deferred, version, refreshes, refusal) => {
    const f = await exposureFixture();
    try {
      for (let index = 0; index < refreshes; index++) f.setSnapshot(snapshot('1', `hash-${index}`));
      const exposure = new OperationExposure(f.host, { version, deferred: deferred ? [id] : [] });
      f.tools.exposure = exposure;
      const selected = (await exposure.search(identity, 'write', 1))[0]!;
      assert.equal(selected.tier, deferred ? 'deferred' : 'codemode-only');
      const target = selected.targets[0]!;
      const wrappers = new OperationExposure(f.host, { version, deferred: [id] }).tools(f.execute);
      await wrappers[0]!.execute({ query: 'write' }, f.api, ctx);
      f.setRefusal(refusal);
      const direct = await f.execute.execute({ targetRef: 'target', call: { ...args, kind: 'operation', name: 'write', version: '1' } }, { ...f.api, callId: 'outer#1' }, ctx);
      const wrapper = await wrappers[1]!.execute({ target, args }, { ...f.api, callId: 'outer#1' }, ctx);
      const coded = await f.run(`text(await aimo.operations.call(${JSON.stringify(id)}, ${JSON.stringify(target)}, ${JSON.stringify(args)}));`);
      assert.equal(direct.isError ?? false, !!refusal);
      assert.equal(wrapper.isError ?? false, !!refusal);
      assert.equal(coded.isError, !!refusal);
      assert.deepEqual(f.intents[0], f.intents[1]);
      assert.deepEqual(f.intents[0], f.intents[f.intents.length - 1]);
      if (refusal) {
        assert.match(textContent(coded), new RegExp(refusal));
        assert.deepEqual(JSON.parse(textContent(direct)), JSON.parse(textContent(wrapper)));
        assert.equal(f.ledger.size, 0);
      } else {
        assert.equal(f.ledger.size, 1);
        const directResult = JSON.parse(textContent(direct)), wrapperResult = JSON.parse(textContent(wrapper));
        assert.equal(wrapperResult.identityKey, directResult.identityKey);
        assert.equal(wrapperResult.executionId, directResult.executionId);
        assert.match(textContent(coded), new RegExp(directResult.executionId));
        assert.equal((await f.journal()).attempts[0]!.identityKey, directResult.identityKey);
        assert.equal((await f.journal()).attempts[0]!.executionId, directResult.executionId);
      }
      assert.equal(f.counts().discovery, 0);
    } finally { await f.close(); }
  }), { seed: 510601, numRuns: 40 });
});

test('stale wrappers and codemode selections fail exactly when catalog hash, identity or exposure version changes', async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom('unchanged', 'snapshot', 'hash', 'identity', 'exposure'), async change => {
    const f = await exposureFixture();
    try {
      const settings = { version: 1, deferred: [id] };
      const exposure = new OperationExposure(f.host, settings);
      const wrappers = exposure.tools(f.execute);
      const activation = await wrappers[0]!.execute({ query: 'write' }, f.api, ctx);
      assert.deepEqual(activation.control?.addTools, [deferredToolName(id, 1)]);
      const selected = JSON.parse(textContent(activation))[0];
      const target = selected.targets[0];
      f.setSnapshot(snapshot(change === 'identity' ? '2' : '1', change === 'hash' ? 'new-hash' : 'hash'));
      if (change === 'snapshot') f.snapshot().document.snapshotId = 'new-snapshot';
      const current = change === 'exposure' ? new OperationExposure(f.host, { version: 2, deferred: [id] }) : exposure;
      f.tools.exposure = current;
      const wrapper = current.tools(f.execute)[1]!;
      const before = f.counts();
      const deferred = await wrapper.execute({ target, args }, f.api, ctx);
      const coded = await f.run(`text(await aimo.operations.call(${JSON.stringify(id)}, ${JSON.stringify(target)}, ${JSON.stringify(args)}));`);
      const stale = !['unchanged', 'snapshot'].includes(change);
      assert.equal(deferred.isError ?? false, stale);
      assert.equal(coded.isError, stale);
      if (stale) {
        assert.match(textContent(deferred), /catalog_reload_required/);
        assert.match(textContent(coded), /catalog_reload_required/);
        assert.equal(f.counts().prepares, before.prepares);
        assert.equal(f.ledger.size, 0);
      }
      assert.equal(f.counts().discovery, 0);
    } finally { await f.close(); }
  }), { seed: 510602, numRuns: 25 });
});

test('search is typed, committed-only, limited to 20; deferred search excludes codemode-only operations', async () => {
  const f = await exposureFixture();
  try {
    f.setSnapshot(snapshot('1', 'hash', 70));
    const exposure = new OperationExposure(f.host, { version: 3, deferred: [id] });
    f.tools.exposure = exposure;
    const projection = projectExposure(f.snapshot(), exposure.settings);
    assert.equal(searchExposure(projection, '').length, 20);
    assert.equal(searchExposure(projection, '', 20, true).length, 1);
    assert.match(projection.find(operation => operation.operationId === id)!.declaration, /value: number/);
    assert.match(projection[0]!.declaration, /applied: boolean/);
    for (const limit of [0, -1, 21, 1.5, NaN]) assert.throws(() => searchExposure(projection, '', limit), /schema_invalid/);
    const tools = exposure.tools(f.execute);
    const absent = await tools[0]!.execute({ query: 'operation-2' }, f.api, ctx);
    assert.deepEqual(JSON.parse(textContent(absent)), []);
    assert.deepEqual(absent.control?.addTools, []);
    const result = await f.run('const found = await aimo.operations.search("write", 1); text(found); text(await aimo.operations.call(found[0].operationId, found[0].targets[0], {parameters:{value:3},expectedGeneration:1}));');
    assert.equal(result.isError, false, textContent(result));
    assert.equal((await f.journal()).attempts[0]!.tool, 'aimo_operations_search');
    assert.equal((await f.journal()).attempts[1]!.tool, 'aimo_execute');
    assert.equal(f.counts().discovery, 0);
  } finally { await f.close(); }
});

test('all catalog sizes keep codemode declarations within P35 budget and default core tool names intact', async () => {
  const f = await exposureFixture();
  try {
    for (const size of [0, 1, 1000]) {
      f.setSnapshot(snapshot('1', 'hash', size));
      const tool = createCodemodeTool(f.host, f.tools);
      assert.ok(Math.ceil(tool.description.length / 4) <= 3000);
      assert.match(tool.description, /declare const aimo: \{ operations:/);
      assert.doesNotMatch(tool.description, /operation-999/);
    }
    const core = createAimoCore(f.host, { codingTools: f.registrations.slice(0, 4) });
    assert.deepEqual(core.tools!.map(tool => tool.name).sort(), [
      'aimo_execute', 'aimo_execution', 'aimo_reload_host', 'aimo_scope', 'aimo_ask', 'aimo_complete',
      'aimo_checkpoint', 'aimo_local_agent', 'aimo_mcp', 'codemode',
    ].sort());
    assert.equal(core.tools!.some(tool => tool.name === 'aimo_operations'), false);
  } finally { await f.close(); }
});

test('unactivated wrappers, mismatched profiles and malformed calls fail without admission or discovery', async () => {
  const f = await exposureFixture();
  try {
    const exposure = new OperationExposure(f.host, { version: 1, deferred: [id] });
    f.tools.exposure = exposure;
    const wrappers = exposure.tools(f.execute);
    const target = (await exposure.search(identity, 'write', 1))[0]!.targets[0]!;
    assert.equal((await wrappers[1]!.execute({ target, args }, f.api, ctx)).isError, true);
    for (const code of [
      `await aimo.operations.call(${JSON.stringify(id)}, "target", {});`,
      'await aimo.operations.search("", 21);',
      `await aimo.operations.call(${JSON.stringify(id)}, ${JSON.stringify({ ...target, profileKey: 'foreign' })}, {});`,
    ]) assert.equal((await f.run(code, code)).isError, true);
    assert.deepEqual(f.counts(), { prepares: 0, admissions: 0, discovery: 0 });
  } finally { await f.close(); }
});
