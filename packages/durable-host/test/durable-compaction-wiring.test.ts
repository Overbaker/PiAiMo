// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import { createRuntimeSummarizer } from '../src/runtime/compaction.js';

test('configured background summarizer uses the compaction model and medium thinking', async () => {
  const faux = fauxProvider({ models: [{ id: 'parent' }, { id: 'compaction', reasoning: true }] });
  const models = createModels(); models.setProvider(faux.provider);
  faux.setResponses([(transcript, options, _state, model) => {
    assert.equal(model.id, 'compaction'); assert.equal(options?.reasoning, 'medium');
    assert.match(JSON.stringify(transcript.messages), /Preserve the execution ids/);
    assert.equal(transcript.messages.filter(message => message.role === 'user').length, 1);
    return fauxAssistantMessage('A bounded continuation summary.');
  }]);
  const summarize = createRuntimeSummarizer({ models, compaction: { model: { provider: faux.provider.id, modelId: 'compaction' }, thinkingLevel: 'medium' } });
  const messages = [{ role: 'user' as const, content: 'Task', timestamp: 0 }];
  assert.equal(await summarize({ messages, instructions: 'Preserve the execution ids', signal: new AbortController().signal }), 'A bounded continuation summary.');
  assert.deepEqual(messages, [{ role: 'user', content: 'Task', timestamp: 0 }]);
  assert.equal(faux.state.callCount, 1);
});

test('unavailable compaction model rejects for a recoverable retry without native fallback', async () => {
  const summarize = createRuntimeSummarizer({ models: createModels(),
    compaction: { model: { provider: 'missing', modelId: 'unavailable' }, thinkingLevel: 'medium' } });
  await assert.rejects(summarize({ messages: [], signal: new AbortController().signal }), /unavailable/);
});
