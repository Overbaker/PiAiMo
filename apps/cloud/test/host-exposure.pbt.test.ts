// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fc from 'fast-check';
import type { HostSnapshot, LedgerExecution } from '@aimo/host-api';
import { OperationExposure, IdentityDoc } from '@aimo/ext-aimo-core';
import { exposureFixture } from '../../../packages/ext-aimo-core/test/exposure-fixture.js';
import { textContent } from '../../../packages/ext-aimo-core/test/durable-codemode-helpers.js';
import { BACKGROUND_CONTEXT } from '../../../packages/durable-host/test/pi-support.js';
import { context, fixture, resolved } from './host-l0-fixture.js';
import { catalogHash } from '../src/host/catalog.js';
import type { AdmissionDependencies } from '../src/host/admission-service.js';
import { HostExecutionIntentsDoc } from '@aimo/durable-host';
import { write } from './host-l0-fixture.js';

const id = 'host/Rhino/RhinoDocument/write@1';
test('E1: real L0 admission and ledger decisions are identical across direct, deferred and codemode calls', async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom('allowed', 'unauthorized', 'reference', 'outside_scope', 'schema'), fc.boolean(), fc.integer({ min: 1, max: 30 }), fc.constantFrom(undefined, 1, 2), async (decision, deferred, exposureVersion, hashSchemaVersion) => {
    const l0 = await fixture(), f = await exposureFixture();
    try {
      const current = { ...context, ...(decision === 'unauthorized' ? { principalId: 'revoked' } : {}) };
      await f.session.commit(async tx => { Object.assign(await tx.doc(IdentityDoc, f.conversation.id), current); }, BACKGROUND_CONTEXT);
      f.tools.hostContext = (_api, innerContext) => ({ ...current, signal: innerContext.abortSignal });
      f.host.admission = l0.admission;
      f.tools.identityKey = async (bound, identity, input) => {
        const intent = await l0.admission.prepare(bound, identity, input);
        if (!intent.ok) throw new Error(`${intent.error.code}: ${intent.error.message}`);
        return intent.value.identityKey;
      };
      f.host.executions.byIdentity = async (_bound, key) => {
        const link = l0.ledger.get(key);
        return { ok: true, value: link ? { executionId: link.executionId, identityKey: key, commandDigest: link.commandDigest, targetRef: 'target', incarnation: resolved.incarnation,
          linkState: 'linked', progress: { stage: 'admitted', elapsedMs: 0, lastObservedAt: '', uiThread: 'unknown' } } as LedgerExecution : undefined };
      };
      if (decision === 'reference') l0.setScope('reference');
      if (decision === 'outside_scope') l0.setScope(undefined);
      const committed: HostSnapshot = {
        document: { snapshotId: 'snapshot', contentHash: 'hash', schemaVersion: 1, completeness: 'complete', catalogs: [{ profileKey: 'profile', catalogHash: catalogHash(resolved.catalog, hashSchemaVersion ?? 1), ...(hashSchemaVersion === undefined ? {} : { hashSchemaVersion }) }] },
        targets: [{ ...f.snapshot().targets[0]!, incarnation: resolved.incarnation }],
        operationIndex: resolved.catalog.operations.map((operation, index) => ({ profileKey: 'profile', name: operation.name, version: operation.version,
          scope: operation.scope, lane: operation.source, mutability: operation.mutability!, schemaRef: `/operation-${index}.json#/parameterSchema` })),
        pages: resolved.catalog.operations.map((operation, index) => ({ path: `/operation-${index}.json`, content: JSON.stringify(operation) })),
        offlineDeviceIds: [], observedScopeRevision: 0,
      };
      f.setSnapshot(committed);
      const exposure = new OperationExposure(f.host, { version: exposureVersion, deferred: deferred ? [id] : [] });
      f.tools.exposure = exposure;
      const selected = (await exposure.search(current, 'write', 1))[0]!;
      assert.equal(selected.tier, deferred ? 'deferred' : 'codemode-only');
      const target = selected.targets[0]!;
      const args = { parameters: decision === 'schema' ? { unexpected: true } : {} };
      const wrappers = new OperationExposure(f.host, { version: exposureVersion, deferred: [id] }).tools(f.execute);
      await wrappers[0]!.execute({ query: 'write' }, f.api, BACKGROUND_CONTEXT);
      const direct = await f.execute.execute({ targetRef: 'target', call: { ...args, kind: 'operation', name: 'write', version: '1' } }, { ...f.api, callId: 'outer#1' }, BACKGROUND_CONTEXT);
      const wrapped = await wrappers[1]!.execute({ target, args }, { ...f.api, callId: 'outer#1' }, BACKGROUND_CONTEXT);
      const coded = await f.run(`text(await aimo.operations.call(${JSON.stringify(id)}, ${JSON.stringify(target)}, ${JSON.stringify(args)}));`);
      assert.equal(direct.isError ?? false, decision !== 'allowed');
      assert.equal(wrapped.isError ?? false, decision !== 'allowed');
      assert.equal(coded.isError, decision !== 'allowed');
      const directResult = JSON.parse(textContent(direct)), wrappedResult = JSON.parse(textContent(wrapped));
      if (decision === 'allowed') {
        assert.equal(wrappedResult.identityKey, directResult.identityKey);
        assert.equal(wrappedResult.executionId, directResult.executionId);
        assert.equal((await f.journal()).attempts[0]!.identityKey, directResult.identityKey);
        assert.equal((await f.journal()).attempts[0]!.executionId, directResult.executionId);
        assert.equal(l0.creates, 1);
        assert.equal(l0.ledger.links().length, 1);
      } else {
        assert.deepEqual(wrappedResult, directResult);
        assert.match(textContent(coded), new RegExp(directResult.code));
        assert.equal(l0.creates, 0);
        assert.equal(l0.ledger.links().length, 0);
      }
      assert.equal(f.counts().discovery, 0);
    } finally { await f.close(); await l0.close(); }
  }), { seed: 510604, numRuns: 30, includeErrorInReport: true });
});

test('catalog binding is rechecked at preparation, gate admission and final allocation without changing ledger identity', async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom('prepare', 'admit', 'allocation'), fc.boolean(), async (stage, changed) => {
    const f = await fixture();
    try {
      const binding = { operationId: id, catalogHash: catalogHash(resolved.catalog), hashSchemaVersion: 2 };
      const dependencies = (f.admission as unknown as { dependencies: AdmissionDependencies }).dependencies;
      const original = dependencies.target, commit = dependencies.commitIntent;
      let refreshed = stage === 'prepare' && changed;
      dependencies.target = async (...args) => {
        const value = await original(...args);
        if (!value.ok || !refreshed) return value;
        const catalog = structuredClone(value.value.catalog);
        catalog.operations[0]!.resultSchema = { type: 'string' };
        return { ...value, value: { ...value.value, catalog } };
      };
      dependencies.commitIntent = async (...args) => {
        await commit(...args);
        if (stage === 'allocation' && changed) refreshed = true;
      };
      const prepared = await f.admission.prepare(context, { taskId: 'task', callId: 'bound' }, write, binding);
      if (stage === 'prepare' && changed) {
        assert.ok(!prepared.ok); assert.equal(prepared.error.code, 'catalog_reload_required');
      } else {
        assert.ok(prepared.ok);
        assert.deepEqual(prepared.value.catalogBinding, binding);
        if (stage === 'admit' && changed) refreshed = true;
        const result = await f.admission.admit(context, prepared.value);
        assert.equal(result.ok, !changed);
        if (!result.ok) assert.equal(result.error.code, 'catalog_reload_required');
      }
      assert.equal(f.creates, changed ? 0 : 1);
      assert.equal(f.ledger.links().length, changed ? 0 : 1);
    } finally { await f.close(); }
  }), { seed: 510605, numRuns: 30, includeErrorInReport: true });
});


for (const hashSchemaVersion of [undefined, 1, 2]) {
  test(`catalog schema ${hashSchemaVersion ?? 'legacy missing'} is preserved in Durable intents and after reopen`, async () => {
    const f = await fixture();
    try {
      const binding = { operationId: id, catalogHash: catalogHash(resolved.catalog, hashSchemaVersion ?? 1), ...(hashSchemaVersion === undefined ? {} : { hashSchemaVersion }) };
      const prepared = await f.admission.prepare(context, { taskId: 'task', callId: 'schema' }, write, binding);
      assert.ok(prepared.ok); assert.ok((await f.admission.admit(context, prepared.value)).ok);
      assert.deepEqual((await f.session.snapshot(HostExecutionIntentsDoc, f.conversation.id, BACKGROUND_CONTEXT))?.intents[prepared.value.identityKey]?.catalogBinding, binding);
      await f.reopen();
      assert.deepEqual((await f.session.snapshot(HostExecutionIntentsDoc, f.conversation.id, BACKGROUND_CONTEXT))?.intents[prepared.value.identityKey]?.catalogBinding, binding);
      assert.ok((await f.admission.admit(context, prepared.value)).ok); assert.equal(f.creates, 1);
      const changed = await f.admission.prepare(context, { taskId: 'task', callId: 'changed-schema' }, write, { ...binding, hashSchemaVersion: hashSchemaVersion === 2 ? 1 : 2 });
      assert.ok(!changed.ok); assert.equal(changed.error.code, 'catalog_reload_required');
    } finally { await f.close(); }
  });
}
