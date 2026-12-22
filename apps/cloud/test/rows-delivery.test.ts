// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { getCurrentSystemPrompt, getCurrentTools } from '@earendil-works/pi-ai/utils/transcript';
import { assertContract, type CompletionRequest } from '@aimo/contracts';
import { bundleRef, deliverySummary, EmbeddedPi, loadBundle, parseDeliverySummary, type PiSession } from '../src/pi.js';
import { id } from '../src/store.js';
import { actor, eventually, ManagedPiFactory, newTask, serviceAt } from './support/round2.js';

test('property: delivery preambles round trip counts and preserve requested text', () => {
  fc.assert(fc.property(fc.constantFrom('text' as const, 'cards' as const), fc.integer({ min: 1, max: 128 }), fc.string().filter(text => !/^(deliverable|expected):/.test(text) && !/^\s*\n/.test(text)), (deliverable, expected, text) => {
    const encoded = deliverySummary(text, { deliverable, expected });
    assert.deepEqual(parseDeliverySummary(encoded), { declaration: { deliverable, expected }, text });
    assert.equal(deliverySummary(encoded, { deliverable, expected }), encoded);
  }), { seed: 3102, numRuns: 100 });
  assert.throws(() => deliverySummary('answer', { expected: 0 }), /expected/);
  assert.throws(() => deliverySummary('expected: 129\nanswer', {}), /expected/);
  assert.equal(deliverySummary('A plain answer.', {}), 'A plain answer.');
});

test('real SDK declares slots early and encodes completion declarations without extending the contract', { timeout: 20_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-rows-delivery-'));
  let session: PiSession | undefined, turn = 0, failure: unknown;
  const declarations: unknown[] = [], requests: CompletionRequest[] = [];
  t.after(async () => { await session?.abort(); session?.dispose(); rmSync(directory, { recursive: true, force: true }); });
  const costs = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  runtime.registerProvider('rows-delivery', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: 'fixture', name: 'fixture', reasoning: false, input: ['text'], cost: costs, contextWindow: 32768, maxTokens: 1024 }], streamSimple: (_model, context) => {
    let content: AssistantMessage['content'];
    try {
      assert.match(getCurrentSystemPrompt(context.messages)!, /measurable judgment.*aimo_create_visual\(format='anchor'\)/);
      assert.match(getCurrentSystemPrompt(context.messages)!, /explicit request for explanation, description or a list/i);
      assert.ok(getCurrentTools(context.messages)?.some(tool => tool.name === 'aimo_declare_delivery'));
      switch (++turn) {
        case 1: content = [{ type: 'toolCall', id: id(), name: 'aimo_declare_delivery', arguments: { deliverable: 'text', expected: 3 } }]; break;
        case 2:
          assert.deepEqual(declarations, [{ deliverable: 'text', expected: 3 }]);
          assert.equal(requests.length, 0);
          content = [{ type: 'toolCall', id: id(), name: 'aimo_complete', arguments: { summary: 'deliverable: text', artifactRefs: [] } }]; break;
        case 3:
          assert.equal(requests.length, 0, 'a declaration alone does not deliver the requested text');
          assert.match(JSON.stringify(context.messages.at(-1)), /text_delivery_required/);
          content = [{ type: 'toolCall', id: id(), name: 'aimo_complete', arguments: { summary: 'The requested full description.', artifactRefs: [], deliverable: 'text' } }]; break;
        default: content = [{ type: 'text', text: 'Done.' }];
      }
    } catch (error) { failure = error; content = [{ type: 'text', text: 'Fixture failed.' }]; }
    const stopReason = content.some(c => c.type === 'toolCall') ? 'toolUse' : 'stop';
    const message: AssistantMessage = { role: 'assistant', content, stopReason, api: 'openai-completions', provider: 'rows-delivery', model: 'fixture', timestamp: Date.now(), usage: { ...costs, totalTokens: 0, cost: { ...costs, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
  } });
  await runtime.setRuntimeApiKey('rows-delivery', 'test-only');
  const bundle = loadBundle();
  session = await new EmbeddedPi({ provider: 'rows-delivery', model: 'fixture', modelRuntime: runtime }).open({ transcriptPath: join(directory, 'history.jsonl'), workingDirectory: directory, bundle, callbacks: {
    delivery: declaration => declarations.push(declaration), discover: async () => ({}), execute: async () => ({}), createCode: async () => ({ artifactId: id(), version: 1 }), requestInput: async () => [],
    complete: async (_summary, _refs, request) => { requests.push(assertContract<CompletionRequest>('CompletionRequest', request)); }, delta() {}, syncHistory() {}, modelTurn() {},
  } });
  await session.prompt('Describe the building.', { runId: id(), conversationId: id(), agentId: id(), skillBundleRef: bundleRef(bundle), authorizedArtifactRefs: [], frozenInput: { clientRequestId: id(), intent: 'Describe the building.', boardId: id(), expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] } });
  assert.ifError(failure);
  assert.equal(requests[0]!.summary, 'deliverable: text\nexpected: 3\n\nThe requested full description.');
  assert.deepEqual(Object.keys(requests[0]!).sort(), ['artifactRefs', 'summary']);
});

test('delivery declaration and full completion text are readable live, in events and after restart', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-rows-projection-'));
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const factory = new ManagedPiFactory(async (_manager, callbacks) => {
    callbacks.delivery!({ deliverable: 'text', expected: 2 });
    await wait;
    await callbacks.complete('deliverable: text\nexpected: 2\n\nRequested full text.', []);
  });
  let service = serviceAt(directory, factory, true);
  t.after(async () => { release(); await service.close(); rmSync(directory, { recursive: true, force: true }); });
  const task = newTask(service), receipt = service.submit(actor, task.conversation.conversationId, task.intent);
  await eventually(() => service.conversation(actor, receipt.conversationId).messages.some(m => m.tool?.name === 'aimo_delivery'), 'declaration not visible');
  const early = service.conversation(actor, receipt.conversationId).messages.find(m => m.tool?.name === 'aimo_delivery')!;
  assert.equal(early.text, 'deliverable: text\nexpected: 2'); assert.equal(early.tool!.status, 'running');
  assert.ok(service.store.replay(receipt.conversationId, 0).some(e => e.type === 'message.completed' && e.payload.messageId === early.messageId));
  release(); await eventually(() => service.getRun(actor, receipt.runId).run.phase === 'terminal', 'completion timed out');
  const completed = service.conversation(actor, receipt.conversationId).messages.find(m => m.tool?.name === 'aimo_delivery')!;
  assert.equal(completed.text, 'deliverable: text\nexpected: 2\n\nRequested full text.'); assert.equal(completed.tool!.status, 'succeeded');
  await service.close(); service = serviceAt(directory, factory);
  assert.deepEqual(service.conversation(actor, receipt.conversationId).messages.find(m => m.tool?.name === 'aimo_delivery'), completed);
});
