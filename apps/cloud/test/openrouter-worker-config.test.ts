// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWorkerModel } from '@aimo/agent-orchestrator';
import { PiWorkerRunner } from '@aimo/agent-orchestrator/pi';
import { loadLocalPiRuntime } from '../src/pi-config.js';
import { readWorkerConfiguration } from '../src/subagents/config.js';

test('OpenRouter deployment configuration loads offline and permits DeepSeek workers with separate auth', async t => {
  const root = mkdtempSync(join(tmpdir(), 'aimo-openrouter-worker-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = join(root, 'config'); mkdirSync(config);
  const deployment = fileURLToPath(new URL('../../../deploy/workbench/', import.meta.url));
  const workers = readWorkerConfiguration(join(deployment, 'workers.example.json'))!;
  const ref = { provider: 'openrouter', id: 'deepseek/deepseek-v4.1-flash' };
  assert.deepEqual(resolveWorkerModel(workers.policy, 'deepseek-4.1').model, ref);
  assert.deepEqual(resolveWorkerModel(workers.policy, ref).model, ref);
  assert.deepEqual(resolveWorkerModel(workers.policy).model, { provider: 'openai-codex', id: 'gpt-6-sol' });
  assert.ok(workers.responseModelRules?.some(rule => rule.provider === ref.provider));
  assert.throws(() => resolveWorkerModel(workers.policy, { ...ref, id: 'deepseek/deepseek-v4-flash' }), /worker_model_not_allowed/);

  const models = JSON.parse(readFileSync(join(deployment, 'pi-models.openrouter.example.json'), 'utf8'));
  models.providers['parent-fixture'] = {
    baseUrl: 'http://127.0.0.1:1', api: 'openai-completions', apiKey: 'fixture-only', models: [{ id: 'parent' }],
  };
  writeFileSync(join(config, 'models.json'), JSON.stringify(models));
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ defaultProvider: 'parent-fixture', defaultModel: 'parent' }));
  writeFileSync(join(config, 'auth.json'), JSON.stringify({ openrouter: { type: 'api_key', key: 'fixture-only-not-a-live-key' } }));
  const before = ['models.json', 'settings.json', 'auth.json'].map(name => readFileSync(join(config, name), 'utf8'));
  const loaded = await loadLocalPiRuntime(config, join(root, 'cache'), false, [ref.provider]);
  assert.equal(loaded.provider, 'parent-fixture'); assert.equal(loaded.model, 'parent');
  const model = loaded.runtime.getModel(ref.provider, ref.id)!;
  assert.ok(model); assert.equal(model.api, 'openai-completions');
  assert.equal(model.baseUrl, 'https://openrouter.ai/api/v1');
  assert.deepEqual(model.input, ['text', 'image']);
  assert.equal(loaded.runtime.hasConfiguredAuth(ref.provider), true);
  const runner = new PiWorkerRunner({ runtime: loaded.runtime, environment: async () => { throw new Error('validation must not start a worker'); } });
  assert.doesNotThrow(() => runner.validateModel(ref));
  assert.deepEqual(['models.json', 'settings.json', 'auth.json'].map(name => readFileSync(join(config, name), 'utf8')), before);
});
