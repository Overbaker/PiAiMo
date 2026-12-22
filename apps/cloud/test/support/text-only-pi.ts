// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage } from '@earendil-works/pi-ai';
import { EmbeddedPi } from '../../src/pi.js';
import { id } from '../../src/store.js';

/** A real embedded Pi whose scripted model completes every task as text-only work in one tool turn. */
export async function textOnlyPi(directory: string): Promise<EmbeddedPi> {
  const costs = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const reply = (content: AssistantMessage['content'], stopReason: 'stop' | 'toolUse') => {
    const message: AssistantMessage = { role: 'assistant', content, stopReason, api: 'openai-completions', provider: 'text-only', model: 'fixture', timestamp: Date.now(), usage: { ...costs, totalTokens: 0, cost: { ...costs, total: 0 } } };
    const stream = createAssistantMessageEventStream(); stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: stopReason, message }); return stream;
  };
  const runtime = await ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null, modelsStorePath: join(directory, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
  runtime.registerProvider('text-only', { api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', apiKey: 'test-only', models: [{ id: 'fixture', name: 'Text-only fixture', reasoning: false, input: ['text'], cost: costs, contextWindow: 32768, maxTokens: 2048 }], streamSimple: (_model, context) =>
    context.messages.at(-1)?.role === 'toolResult'
      ? reply([{ type: 'text', text: '已完成。' }], 'stop')
      : reply([{ type: 'toolCall', id: id(), name: 'aimo_complete', arguments: { summary: 'Text-only answer delivered.', artifactRefs: [] } }], 'toolUse') });
  return new EmbeddedPi({ provider: 'text-only', model: 'fixture', modelRuntime: runtime });
}
