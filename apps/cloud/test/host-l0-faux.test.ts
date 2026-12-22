// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { BACKGROUND_CONTEXT } from '../../../packages/durable-host/test/pi-support.js';
import { Harness, createRegistry, defineExtension, defineTool, MemoryStorage } from '../../../packages/durable-host/test/pi-support.js';
import { AimoExecuteInputSchema } from '@aimo/host-api';
import { context, fixture, operation } from './host-l0-fixture.js';

const { createModels } = await import('../../../packages/durable-host/test/pi-support.js');
const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import('../../../packages/durable-host/test/pi-support.js');

test('Pi 1.1.0 faux provider drives a replay-safe tool through L0 without real model calls', { timeout: 10_000 }, async () => {
  const f = await fixture();
  let harness: Harness | undefined;
  try {
    const tool = defineTool({ name: 'aimo_execute', description: 'Execute through L0', parameters: AimoExecuteInputSchema, replay: 'safe',
      async execute(input, api) {
        const prepared = await f.admission.prepare(context, { taskId: String(api.taskId), callId: api.callId }, input);
        if (!prepared.ok) throw new Error(prepared.error.message);
        const admitted = await f.admission.admit(context, prepared.value);
        return { content: [{ type: 'text', text: JSON.stringify(admitted) }] };
      },
    });
    const extension = defineExtension({ name: 'host-fixture', tools: [tool] });
    const registry = createRegistry(); registry.install(extension);
    const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
    faux.setResponses([fauxAssistantMessage([fauxToolCall('aimo_execute', operation, { id: 'faux-call' })], { stopReason: 'toolUse' }), fauxAssistantMessage('admitted')]);
    harness = await Harness.open(new MemoryStorage(), { models, registry }, BACKGROUND_CONTEXT);
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { model: { provider: faux.provider.id, modelId: faux.getModel().id }, extensions: [extension] } });
    const submission = await root.submit({ type: 'input', content: 'Read host state' }, BACKGROUND_CONTEXT);
    const settled = await submission.wait(BACKGROUND_CONTEXT);
    assert.equal(settled.status, 'done'); assert.equal(faux.state.callCount, 2);
    assert.equal(f.creates, 1); assert.equal(f.ledger.links()[0]!.linkState, 'linked');
    assert.equal(f.store.all('dispatch_outbox').length, 1);
  } finally { await harness?.close(BACKGROUND_CONTEXT); await f.close(); }
});
