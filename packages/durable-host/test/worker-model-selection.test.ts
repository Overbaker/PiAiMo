// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { workerServices } from '../src/workers.js';
import type { DurableModels } from '../src/models.js';

const identity = { tenant: 'tenant', principalId: 'user', projectId: 'project', conversationId: 'conversation' };
const selected = { role: 'workerMimoPro', provider: 'openrouter', id: 'xiaomi/mimo-v2.6-pro', configRevision: 'revision',
  model: { provider: 'openrouter', modelId: 'scoped-model-ref' }, contextWindow: 1000000, type: 'chat' };
const models = { roles: { workerMimoPro: selected }, health: { workerMimoPro: { available: true } } } as unknown as DurableModels;

test('run-scoped worker resolution keeps package alias but pins selected provider/model; rejects missing identity and denied roles', () => {
  const workers = workerServices({ harness: {} as never, models, authorize: () => true, runKey: () => 'run',
    resolveRole(role, context) { assert.deepEqual(context, identity); return role === 'workerFast' || role === 'workerMimoPro' ? 'workerMimoPro' : undefined; } });
  assert.equal(workers.resolve('workerFast'), undefined);
  assert.equal(workers.resolve('workerStrong', identity), undefined);
  assert.deepEqual(workers.resolve('workerFast', identity), { ...selected, role: 'workerFast' });
  assert.deepEqual(workers.resolve('workerMimoPro', identity), selected);
});

test('selected unavailable model cannot fall back to another provider', () => {
  const workers = workerServices({ harness: {} as never, models: { ...models, health: { workerMimoPro: { available: false } } } as DurableModels,
    authorize: () => true, runKey: () => 'run', resolveRole: () => 'workerMimoPro' });
  assert.equal(workers.resolve('workerFast', identity), undefined);
});
