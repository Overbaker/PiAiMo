// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot } from '../src/host/snapshot.js';
import { snapshotConversationKey } from '../src/host/snapshot-service.js';
import { context, fixture, value } from './snapshot-fixture.js';
test('admission before a real Pi faux request and its snapshot prompt', async () => {
  const { fauxProvider, fauxAssistantMessage } = await import('../../../packages/durable-host/test/pi-support.js');
  const { createModels } = await import('../../../packages/durable-host/test/pi-support.js');
  const { BACKGROUND_CONTEXT } = await import('../../../packages/durable-host/test/pi-support.js');
  const { Harness, MemoryStorage, createRegistry, defineExtension, section } = await import('../../../packages/durable-host/test/pi-support.js');
  const f = fixture();
  const faux = fauxProvider();
  let prompt = '';
  faux.setResponses([(transcript: { messages: unknown[] }) => {
    assert.ok(f.store.get('aimo.snapshot', snapshotConversationKey(context)));
    assert.ok(JSON.stringify(transcript.messages).includes(valueSnapshot.document.contentHash));
    return fauxAssistantMessage('done');
  }]);
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(defineExtension({ name: 'snapshot-test', sections: [section('snapshot', () => prompt)] }));
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
  let valueSnapshot: ReturnType<typeof buildSnapshot>;
  try {
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: faux.models[0].provider, modelId: faux.models[0].id } } });
    value(await f.service.withSnapshot(context, async snapshot => {
      valueSnapshot = value(await f.service.read(context));
      prompt = JSON.stringify(value(await f.service.contextData(context)).snapshot.document);
      const submitted = await root.submit({ type: 'input', content: 'hello' }, BACKGROUND_CONTEXT);
      const settled = await submitted.wait(BACKGROUND_CONTEXT);
      assert.equal(settled.status, 'done', JSON.stringify(settled));
      return snapshot.document;
    }));
    assert.equal(faux.state.callCount, 1);
  } finally { await harness.close(BACKGROUND_CONTEXT); f.close(); }
});

