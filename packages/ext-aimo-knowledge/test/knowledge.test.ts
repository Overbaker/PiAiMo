// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fc from 'fast-check';
import type { HostApi } from '@aimo/host-api';
import { defineExtension } from '@earendil-works/pi-durable';
import { createExtension, KnowledgeRecall } from '../src/index.js';
import { Identity } from '../src/identity.js';
import { ctx, identity, open } from './helpers.js';

it('knowledge delegates validated arguments and committed tenant identity and records only source ids', async () => {
  const calls: unknown[] = [];
  const host = { knowledge: { async request(context, call, input) {
    calls.push({ context: { ...context, signal: undefined }, call, input });
    return { ok: true, value: { status: 'found', results: [{ sourceId: 'source', content: 'reference' }] } };
  } } } as HostApi;
  const extension = createExtension(host), runtime = await open([extension]);
  try {
    assert.equal((await runtime.call('aimo_knowledge', { action: 'search', query: 'facade', topK: 2 })).isError, false);
    assert.deepEqual((calls[0] as any).context, { ...identity, signal: undefined });
    assert.deepEqual((calls[0] as any).input, { action: 'search', query: 'facade', topK: 2 });
    assert.ok((calls[0] as any).call.taskId); assert.equal((calls[0] as any).call.callId, 'call-1');
    const doc = await runtime.harness.snapshot(KnowledgeRecall, runtime.root.id, ctx);
    assert.deepEqual(doc?.recalls['call-1'], { action: 'search', sourceIds: ['source'] });
    assert.doesNotMatch(JSON.stringify(doc), /reference/);
    assert.equal((await runtime.call('aimo_knowledge', { action: 'search', query: 'facade', projectId: 'foreign' })).isError, true);
    assert.equal(calls.length, 1);
    await runtime.root.commit(async tx => { (await tx.doc(Identity, runtime.root.id)).tenant = ''; }, ctx);
    assert.equal((await runtime.call('aimo_knowledge', { action: 'search', query: 'facade' })).isError, true);
    assert.equal(calls.length, 1);
  } finally { await runtime.close(); }
});

it('knowledge host refusals and unavailable backends never become empty recall', async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom('knowledge_unavailable', 'unauthorized', 'knowledge_source_missing'), async code => {
    const runtime = await open([createExtension({ knowledge: { request: async () => ({ ok: false, error: { code, message: code } }) } } as HostApi)]);
    try { const result = await runtime.call('aimo_knowledge', { action: 'read', sourceId: 'source' });
      assert.equal(result.isError, true); assert.match(JSON.stringify(result.content), new RegExp(code));
      assert.equal(await runtime.harness.snapshot(KnowledgeRecall, runtime.root.id, ctx), undefined);
    } finally { await runtime.close(); }
  }), { seed: 3101, numRuns: 12 });
  const runtime = await open([createExtension({} as HostApi)]);
  try { assert.equal((await runtime.call('aimo_knowledge', { action: 'search', query: 'facade' })).isError, true); }
  finally { await runtime.close(); }
});

it('installed knowledge is absent from a core-only conversation', async () => {
  const core = defineExtension({ name: 'aimo-core' });
  const runtime = await open([core, createExtension({} as HostApi)], [core]);
  try { assert.deepEqual((await runtime.root.agent(ctx)).tools, []); assert.equal(await runtime.harness.snapshot(KnowledgeRecall, runtime.root.id, ctx), undefined); }
  finally { await runtime.close(); }
});
