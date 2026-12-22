// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { it } from 'node:test';
import fc from 'fast-check';
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import type { ConversationDocToken, JsonObject } from '@earendil-works/pi-durable';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import { createAimoCore, manifest, aimoDocuments, IdentityDoc } from '../src/index.js';
import { ctx, fakeHost, identity, openCore } from './helpers.js';

const names = ['read', 'write', 'edit', 'bash', 'codemode', 'aimo_execute', 'aimo_execution', 'aimo_reload_host', 'aimo_scope', 'aimo_ask', 'aimo_complete', 'aimo_checkpoint', 'aimo_local_agent', 'aimo_mcp'].sort();

it('P02: core tools and section precedence do not depend on installation order', async () => {
  assert.deepEqual(manifest, { name: 'aimo-core', version: '0.1.0', order: 0 });
  await fc.assert(fc.asyncProperty(fc.boolean(), async reverse => {
    const core = createAimoCore(fakeHost(), { codingTools: CodingTools.tools! });
    const runtime = await openCore(fakeHost(), undefined, reverse ? [core, CodingTools] : [CodingTools, core]);
    try {
      const agent = await runtime.root.agent(ctx);
      assert.deepEqual(agent.tools.map(tool => tool.name).sort(), names);
      assert.deepEqual(agent.extensions.map(extension => extension.name), ['aimo-core', CodingTools.name]);
      assert.match(agent.tools.find(tool => tool.name === 'read')!.description, /PNG/);
      assert.equal(aimoDocuments['aimo.pair'].definition.scope, 'session');
      assert.ok(await runtime.harness.snapshot(aimoDocuments['aimo.pair'], ctx));
      const { 'aimo.pair': _pair, ...conversationDocuments } = aimoDocuments;
      const tokens: ConversationDocToken<JsonObject>[] = Object.values(conversationDocuments);
      for (const document of tokens) {
        assert.equal(document.definition.scope, 'conversation');
        assert.equal(document.definition.fork, 'initial');
        assert.ok(await runtime.harness.snapshot(document, runtime.root.id, ctx));
      }
    } finally { await runtime.close(); }
  }), { seed: 502, numRuns: 12 });
});

it('P38: the core profile performs only parent requests, without advisory models or tasks', async () => {
  const runtime = await openCore();
  const requested: string[] = [];
  runtime.faux.setResponses([(_input, _options, _state, model) => {
    requested.push(model.id);
    return fauxAssistantMessage('parent answer');
  }]);
  try {
    await (await runtime.root.submit({ type: 'input', content: 'hello' }, ctx)).wait(ctx);
    assert.deepEqual(requested, ['parent']);
    assert.equal(runtime.faux.state.callCount, 1);
    assert.equal(runtime.core.hooks, undefined);
    assert.equal(runtime.core.tasks, undefined);
  } finally { await runtime.close(); }
});

it('thin tool delegates preserve arguments, committed identity and service results', async () => {
  const host = fakeHost();
  const calls: unknown[] = [];
  const admitted = { executionId: 'exec', targetRef: 'target', identityKey: 'key', status: 'admitted' as const };
  host.admission.prepare = async (context, callIdentity, input) => {
    assert.deepEqual({ ...context, signal: undefined }, { ...identity, durableConversationId: String(runtime.root.id), signal: undefined });
    calls.push(['prepare', input, callIdentity]);
    return { ok: true, value: { input, identity: callIdentity, identityKey: 'key', commandDigest: 'digest', normalizedCommand: {} } };
  };
  host.admission.admit = async (_context, intent) => { calls.push(['admit', intent.identityKey]); return { ok: true, value: admitted }; };
  host.executions.status = async (_context, ids) => { calls.push(['status', ids]); return { ok: true, value: {} }; };
  host.executions.wait = async (_context, ids, mode) => { calls.push(['wait', ids, mode]); return { ok: true, value: { receipts: {}, pendingExecutionIds: ids } }; };
  host.executions.reconcile = async (_context, ids) => { calls.push(['reconcile', ids]); return { ok: true, value: {} }; };
  host.executions.cancel = async (_context, ids) => { calls.push(['cancel', ids]); return { ok: true, value: { exec: { cancelState: 'requested' } } }; };
  host.snapshot.refresh = async (_context, input) => {
    calls.push(['refresh', input]);
    return { ok: true, value: { snapshotId: 'new', contentHash: `sha256:${'a'.repeat(64)}`, changes: { added: [], removed: [], replaced: [] } } };
  };
  host.scope.read = async () => { calls.push(['scope.read']); return { ok: true, value: { revision: 1, entries: [] } }; };
  host.scope.propose = async (_context, input) => {
    calls.push(['scope.propose', input]);
    return { ok: true, value: { proposalId: 'proposal', ...input, result: { revision: 1, entries: [], decision: 'pending_user' } } };
  };
  host.questions.ask = async (_context, input) => {
    calls.push(['ask', input]);
    return { ok: true, value: { requestId: 'question', status: 'assumed', assumptions: [{ id: 'q', answer: 'blue' }] } };
  };
  host.delivery.complete = async (_context, input, commit) => {
    calls.push(['complete', input]);
    const value = { deliveryId: 'delivery', status: 'delivered' as const };
    await commit(value);
    return { ok: true, value };
  };
  const runtime = await openCore(host);
  try {
    const input = { targetRef: 'target', call: { kind: 'operation', name: 'op', version: '1', expectedGeneration: 2 } };
    const result = await runtime.call('aimo_execute', input);
    assert.equal(result.isError, false);
    assert.deepEqual(JSON.parse(result.content.find(block => block.type === 'text')!.text), admitted);
    assert.deepEqual((calls[0] as unknown[])[1], input);
    assert.match(JSON.stringify(calls[0]), /call-1/);
    for (const action of ['status', 'wait', 'reconcile', 'cancel']) await runtime.call('aimo_execution', { action, executionIds: ['exec'], ...(action === 'wait' ? { mode: 'any' } : {}) });
    await runtime.call('aimo_reload_host', { reason: 'explicit' });
    await runtime.call('aimo_scope', { action: 'read' });
    await runtime.call('aimo_scope', { action: 'propose', expectedRevision: 1, changes: [] });
    await runtime.call('aimo_ask', { questions: [{ id: 'q', kind: 'preference', prompt: 'color?', default: 'blue' }] });
    await runtime.call('aimo_complete', { summary: 'done', deliverables: [] });
    assert.deepEqual(calls.map(call => (call as unknown[])[0]), ['prepare', 'admit', 'status', 'wait', 'reconcile', 'cancel', 'refresh', 'scope.read', 'scope.propose', 'ask', 'complete']);
    assert.deepEqual(calls[3], ['wait', ['exec'], 'any']);
    const before = calls.length;
    const invalid = await runtime.call('aimo_execute', { targetRef: 'target', call: { kind: 'code', lane: 'cs', description: 'both', path: '/x', source: 'x' } });
    assert.equal(invalid.isError, true);
    assert.equal(calls.length, before);
    assert.equal((await runtime.call('codemode', { code: '1 + 1' })).isError, true);
    const stale = { code: 'target_stale' as const, message: 'replaced', expected: { incarnation: 'old', generation: 2 }, actual: { incarnation: 'new', generation: 0 }, refresh: true as const };
    host.admission.prepare = async () => ({ ok: false, error: stale });
    const refused = await runtime.call('aimo_execute', input);
    assert.equal(refused.isError, true);
    assert.deepEqual(JSON.parse(refused.content.find(block => block.type === 'text')!.text), stale);
    assert.equal(calls.length, before);
    await runtime.root.commit(async tx => { (await tx.doc(IdentityDoc, runtime.root.id)).principalId = ''; }, ctx);
    assert.equal((await runtime.call('aimo_scope', { action: 'read' })).isError, true);
    assert.equal(calls.length, before);
  } finally { await runtime.close(); }
});
