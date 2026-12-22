// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { defineExtension, defineTool } from '@earendil-works/pi-durable';
import { Type } from '@aimo/host-api';
import { fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { context, ctx, runtimeFixture } from './durable-runtime-fixture.js';

export async function busyFixture() {
  const f = await runtimeFixture('idle');
  let started!: () => void, release!: () => void;
  const began = new Promise<void>(resolve => { started = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const tool = defineTool({ name: 'hold', description: 'Hold a tool round', parameters: Type.Object({}), replay: 'safe',
    async execute(_args, _api, invocation) {
      started();
      await new Promise<void>((resolve, reject) => {
        const abort = () => reject(new Error('hold aborted'));
        invocation.abortSignal?.addEventListener('abort', abort, { once: true });
        void held.then(() => { invocation.abortSignal?.removeEventListener('abort', abort); resolve(); });
        if (invocation.abortSignal?.aborted) abort();
      });
      return { output: [{ type: 'text', text: 'released' }] };
    },
  });
  const extension = defineExtension({ name: 'busy', tools: [tool] });
  f.harness.resume();
  const registry = (await f.root.agent(ctx)).extensions;
  f.registry.install(extension);
  await f.root.configure({ extensions: [...registry, extension] }, ctx);
  f.faux.setResponses([fauxAssistantMessage(fauxToolCall('hold', {}, { id: 'hold' }), { stopReason: 'toolUse' }), fauxAssistantMessage('done')]);
  const submission = await f.receipts.submit(context, { type: 'input', content: 'work' });
  await began;
  return { ...f, release, submission };
}

