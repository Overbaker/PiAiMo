// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import type { DurableModels, ResolvedModelRole } from '@aimo/durable-host';
import { createDurableExperienceGate } from '../src/durable/experience-gate.js';
import type { CaptureContext } from '../src/experience/gate.js';

const input: CaptureContext = { runId: 'run', projectId: 'project', intent: 'facade', summary: 'done', outcome: 'succeeded', executions: [], artifacts: [], workers: [] };
function fixture(available = true) {
  const faux = fauxProvider({ models: [{ id: 'flash', input: ['text'], reasoning: false }, { id: 'fast', input: ['text'], reasoning: false }] });
  const models = createModels(); models.setProvider(faux.provider);
  const role = (name: ResolvedModelRole['role'], id: string) => ({ role: name, provider: faux.provider.id, id, configRevision: 'fixture', type: 'chat', contextWindow: 32000, model: { provider: faux.provider.id, modelId: id } }) as ResolvedModelRole;
  const durable = { models, roles: { workerDeepSeekFlash: role('workerDeepSeekFlash', 'flash'), workerFast: role('workerFast', 'fast') }, health: { workerDeepSeekFlash: { available }, workerFast: { available: true } } } as unknown as DurableModels;
  return { faux, durable };
}

test('Durable capture uses Flash with bounded output and no thinking, independently of workerFast', async () => {
  const { faux, durable } = fixture();
  faux.setResponses([(_context, options, _state, model) => {
    assert.equal(model.id, 'flash');
    assert.equal(options?.maxTokens, 1200);
    assert.equal(options?.reasoning, undefined);
    return fauxAssistantMessage('{"entries":[]}');
  }]);
  const gate = createDurableExperienceGate(durable);
  assert.ok(gate);
  const result = await gate(input, new AbortController().signal);
  assert.ok(result && 'text' in result);
  assert.equal(result.text, '{"entries":[]}');
  assert.equal(result.model, faux.provider.id + '/flash');
});

test('unavailable Flash does not silently escalate to the other worker model', () => {
  assert.equal(createDurableExperienceGate(fixture(false).durable), undefined);
});

test('older installations can still use their configured fast worker', async () => {
  const { faux, durable } = fixture();
  delete durable.roles.workerDeepSeekFlash;
  faux.setResponses([fauxAssistantMessage('{"entries":[]}')]);
  const result = await createDurableExperienceGate(durable)!(input, new AbortController().signal);
  assert.ok(result && 'model' in result);
  assert.equal(result.model, faux.provider.id + '/fast');
});
