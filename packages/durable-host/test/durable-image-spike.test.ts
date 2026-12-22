// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { it } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { stream } from '@earendil-works/pi-ai/api/openai-codex-responses';
import { fauxAssistantMessage } from '@earendil-works/pi-ai/providers/faux';
import { createRegistry, Harness, ToolResultEntry } from '@earendil-works/pi-durable';
import type { EntryRecord } from '@earendil-works/pi-durable';
import { imageSpikeModels, spikeExtension, spikeImage, spikeModel, spikePrompt, spikeTool } from '../scripts/image-spike-fixture.js';
import { durableSettings, openDurableStorage } from '../src/index.js';
import { withDirectory } from './helpers.js';

function imageEntry(entries: readonly EntryRecord[]) {
  const results = entries.filter(entry => ToolResultEntry.is(entry));
  assert.equal(results.length, 1);
  const entry = results[0]!;
  const message = entry.model?.[0];
  assert.ok(message && message.role === 'toolResult');
  assert.equal(message.toolName, spikeTool.name);
  assert.equal(message.toolCallId, 'image-spike-call');
  assert.equal(message.isError, false);
  assert.deepEqual(message.content, [spikeImage]);
  return entry;
}

it('Durable image survives commit, Codex request building, watch reconnect and storage reopen', { timeout: 15_000 }, () => withDirectory(async directory => {
  const bytes = Buffer.from(spikeImage.data, 'base64');
  assert.equal(bytes.length, 97);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), 'becf0cf30d6978325d9ccdea315923e2dbbf7e591c2857b92b5f82e41957bb98');
  assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(bytes.readUInt32BE(16), 32);
  assert.equal(bytes.readUInt32BE(20), 32);

  let payload: unknown;
  let transportCalls = 0;
  const intercepted = 'image-spike: payload captured before transport';
  const dummyToken = `offline.${Buffer.from(JSON.stringify({
    'https://api.openai.com/auth': { chatgpt_account_id: 'offline-image-spike' },
  })).toString('base64')}.unsigned`;
  const { models, faux } = imageSpikeModels(async (context, options, _state, model) => {
    assert.equal(model.id, spikeModel.id);
    assert.equal(options?.reasoning, 'high');
    const toolResult = context.messages.find(message => message.role === 'toolResult');
    assert.ok(toolResult && toolResult.role === 'toolResult');
    assert.deepEqual(toolResult.content, [spikeImage]);
    const captured = await stream(spikeModel, context, {
      apiKey: dummyToken, env: {}, transport: 'sse', reasoningEffort: 'high', maxRetries: 0,
      fetch: async () => { transportCalls++; throw new Error('Offline spike must never send a request'); },
      onPayload: body => { payload = structuredClone(body); throw new Error(intercepted); },
    }).result();
    assert.equal(captured.stopReason, 'error');
    assert.equal(captured.errorMessage, intercepted);
    return fauxAssistantMessage('A solid red square.');
  });
  const registry = createRegistry();
  registry.install(spikeExtension);
  const path = join(directory, 'image.sqlite');
  const storage = await openDurableStorage(path);
  const harness = await Harness.open(storage, { models, registry, settings: durableSettings() }, BACKGROUND_CONTEXT);
  let committed: EntryRecord;
  try {
    harness.resume();
    const root = await harness.root(BACKGROUND_CONTEXT, {
      agent: { model: { provider: spikeModel.provider, modelId: spikeModel.id }, thinkingLevel: 'high', extensions: [spikeExtension] },
    });
    const initial = await root.watch(BACKGROUND_CONTEXT);
    assert.equal(initial.value.entries.some(entry => ToolResultEntry.is(entry)), false);
    initial.start(async () => {});
    assert.equal((await initial.stop()).kind, 'stopped');

    const submission = await root.submit({ type: 'input', content: spikePrompt }, BACKGROUND_CONTEXT);
    assert.equal((await submission.wait(BACKGROUND_CONTEXT)).status, 'done');
    assert.equal(faux.state.callCount, 2);
    assert.equal(faux.getPendingResponseCount(), 0);
    assert.equal(transportCalls, 0);
    assert.ok(payload);
    const body = payload as { model: string; reasoning: { effort: string }; input: { type: string; call_id?: string; output?: unknown }[] };
    assert.equal(body.model, 'gpt-6-astra');
    assert.equal(body.reasoning.effort, 'high');
    const outputs = body.input.filter(item => item.type === 'function_call_output');
    assert.equal(outputs.length, 1);
    assert.equal(outputs[0]!.call_id, 'image-spike-call');
    assert.deepEqual(outputs[0]!.output, [{ type: 'input_image', detail: 'auto', image_url: `data:image/png;base64,${spikeImage.data}` }]);

    const entries = await root.entries({}, 100, undefined, BACKGROUND_CONTEXT);
    assert.equal(entries.next, undefined);
    committed = imageEntry(entries.items);
    assert.deepEqual((await storage.entry(committed.id, BACKGROUND_CONTEXT))?.entry, committed);
    const reconnect = await root.watch(BACKGROUND_CONTEXT);
    try {
      assert.deepEqual(imageEntry(reconnect.value.entries), committed);
    } finally {
      await reconnect.stop();
    }
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }

  const reopened = await Harness.open(await openDurableStorage(path), { models, registry, settings: durableSettings() }, BACKGROUND_CONTEXT);
  try {
    const root = await reopened.root(BACKGROUND_CONTEXT);
    const entries = await root.entries({}, 100, undefined, BACKGROUND_CONTEXT);
    assert.equal(entries.next, undefined);
    assert.deepEqual(imageEntry(entries.items), committed!);
    const reconnect = await root.watch(BACKGROUND_CONTEXT);
    try {
      assert.deepEqual(imageEntry(reconnect.value.entries), committed!);
    } finally {
      await reconnect.stop();
    }
    assert.equal(faux.state.callCount, 2);
  } finally {
    await reopened.close(BACKGROUND_CONTEXT);
  }
}));
