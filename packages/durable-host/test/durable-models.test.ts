// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { it } from 'node:test';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { fauxAssistantMessage, fauxProvider } from '@earendil-works/pi-ai/providers/faux';
import type { SimpleStreamOptions } from '@earendil-works/pi-ai';
import { buildModels, durableSettings, startDurableHost } from '../src/index.js';
import type { AimoModelsConfig } from '../src/index.js';
import { withDirectory } from './helpers.js';

function config(): AimoModelsConfig {
  return {
    models: { parent: { provider: 'openai-codex', id: 'gpt-6-astra', thinkingLevel: 'high', contextWindow: 800000 },
      compaction: { provider: 'openai-codex', id: 'gpt-6-luna', thinkingLevel: 'medium' } },
    providers: {
      'openai-codex': {
        baseUrl: 'https://configured.invalid/backend-api',
        api: 'openai-codex-responses',
        headers: { 'x-provider': 'configured', 'x-override': 'provider' },
        models: [
          { id: 'gpt-6-astra', name: 'Configured Astra', contextWindow: 800000, maxTokens: 65536, reasoning: true, input: ['text', 'image'],
            cost: { input: 2, output: 8, cacheRead: 1, cacheWrite: 0 }, headers: { 'x-override': 'model' } },
          { id: 'gpt-6-luna', name: 'Configured Luna', contextWindow: 800000, maxTokens: 32768, reasoning: true, input: ['text'],
            cost: { input: 1, output: 4, cacheRead: 0.5, cacheWrite: 0 } },
        ],
      },
    },
  };
}

it('builds Pi 1.4.0 models from supplied metadata and sets the required agent choices', () => {
  const configured = config();
  const before = JSON.stringify(configured);
  const built = buildModels(configured);
  const astra = built.models.getModel('openai-codex', 'gpt-6-astra');
  const luna = built.models.getModel('openai-codex', 'gpt-6-luna');
  assert.ok(astra && luna);
  assert.equal(astra.contextWindow, 800000);
  assert.equal(astra.baseUrl, 'https://configured.invalid/backend-api');
  assert.equal(astra.name, 'Configured Astra');
  assert.equal(astra.api, 'openai-codex-responses');
  assert.deepEqual(astra.headers, { 'x-provider': 'configured', 'x-override': 'model' });
  assert.deepEqual(astra.cost, { input: 2, output: 8, cacheRead: 1, cacheWrite: 0 });
  assert.equal(luna.maxTokens, 32768);
  assert.ok(built.models.getModels().length >= 2);
  assert.equal(built.parent.thinkingLevel, 'high');
  assert.equal(built.compaction.thinkingLevel, 'medium');
  assert.equal(JSON.stringify(configured), before);
});

it('D9/D10: settings equal the design values exactly', () => {
  assert.deepEqual(durableSettings(), {
    compaction: { enabled: true, reserveTokens: 65536, keepRecentTokens: 32768, backgroundTokens: 131072 },
    toolExecution: 'parallel', progress: { persistWithinMs: 0, partialIntervalMs: 100, outputIntervalMs: 250 },
    steeringMode: 'all', followUpMode: 'one-at-a-time',
  });
});

it('P10: faux provider receives the configured model identifier and thinking level through the Harness', { timeout: 10_000 }, () => withDirectory(async directory => {
  const faux = fauxProvider({ provider: 'openai-codex', api: 'openai-codex-responses' });
  const requests: { id: string; reasoning: SimpleStreamOptions['reasoning']; contextWindow: number }[] = [];
  faux.setResponses([(_context, options, _state, model) => {
    requests.push({ id: `${model.provider}/${model.id}`, reasoning: options?.reasoning, contextWindow: model.contextWindow });
    return fauxAssistantMessage('done');
  }, (_context, options, _state, model) => {
    requests.push({ id: `${model.provider}/${model.id}`, reasoning: options?.reasoning, contextWindow: model.contextWindow });
    return fauxAssistantMessage('summary');
  }]);
  const built = buildModels(config(), { provider: faux.provider });
  const host = await startDurableHost({
    storagePath: join(directory, 'durable.sqlite'), lockPath: join(directory, 'owner.sqlite'),
    models: built.models, settings: durableSettings(), extensions: [],
  });
  try {
    const root = await host.harness.root(BACKGROUND_CONTEXT, { agent: built.parent });
    const submission = await root.submit({ type: 'input', content: 'hello' }, BACKGROUND_CONTEXT);
    assert.equal((await submission.wait(BACKGROUND_CONTEXT)).status, 'done');
    await root.configure(built.compaction, BACKGROUND_CONTEXT);
    const summary = await root.submit({ type: 'input', content: 'summarize' }, BACKGROUND_CONTEXT);
    assert.equal((await summary.wait(BACKGROUND_CONTEXT)).status, 'done');
    assert.deepEqual(requests, [
      { id: 'openai-codex/gpt-6-astra', reasoning: 'high', contextWindow: 800000 },
      { id: 'openai-codex/gpt-6-luna', reasoning: 'medium', contextWindow: 800000 },
    ]);
    assert.equal(faux.state.callCount, 2);
  } finally {
    await host.close();
  }
}));

it('refuses explicit invalid roles, incomplete model metadata, unsupported APIs and unsupported reasoning', () => {
  assert.throws(() => buildModels({ providers: {}, models: { parent: undefined } }), /parent: model_role_missing/);
  const configured = config();
  const provider = configured.providers['openai-codex']!;
  assert.throws(() => buildModels({ ...configured, providers: { 'openai-codex': { ...provider, models: [{ id: 'gpt-6-astra', maxTokens: 0 }] } } }), /model_metadata_invalid/);
  assert.throws(() => buildModels({ ...configured, providers: { 'openai-codex': { ...provider, models: [{ id: 'gpt-6-astra', api: 'openai-completions' }] } } }), /model_api_unsupported/);
  assert.throws(() => buildModels({ ...configured, providers: { 'openai-codex': { ...provider, models: provider.models!.map(model => ({ ...model, reasoning: false })) } } }), /model_thinking_level_unsupported/);
});

it('delegates authentication lazily through the host port without reading a credential store', async () => {
  const faux = fauxProvider({ provider: 'openai-codex', api: 'openai-codex-responses' });
  let calls = 0;
  const built = buildModels(config(), { provider: faux.provider, async resolveAuth(signal) {
    assert.equal(signal.aborted, false); calls++;
    return { apiKey: 'faux-auth', headers: { 'x-synthetic-auth': 'fixture' } };
  } });
  assert.equal(calls, 0);
  const resolved = await built.models.getAuth('openai-codex');
  assert.equal(calls, 1);
  assert.equal(resolved?.auth.apiKey, 'faux-auth');
  assert.equal(resolved?.auth.headers?.['x-synthetic-auth'], 'fixture');
});

it('Pi keeps system context first and preserves prior messages across idle turns', { timeout: 10_000 }, () => withDirectory(async directory => {
  const { openExecutionHost } = await import('../src/runtime/bootstrap.js');
  const { defineExtension, section } = await import('@earendil-works/pi-durable');
  const extension = defineExtension({ name: 'timing-fixture', sections: [section('timing-fixture', () => 'Offline system prompt.')] });
  const faux = fauxProvider({ provider: 'openai-codex', api: 'openai-codex-responses' });
  const roles: string[][] = [];
  faux.setResponses([context => {
    roles.push(context.messages.map(message => message.role));
    return fauxAssistantMessage('first', { durationMs: 12 });
  }, context => {
    roles.push(context.messages.map(message => message.role));
    return fauxAssistantMessage('second', { durationMs: 15 });
  }]);
  const built = buildModels(config(), { provider: faux.provider });
  const host = await openExecutionHost({ storagePath: join(directory, 'durable.sqlite'), lockPath: join(directory, 'owner.sqlite'),
    models: built.models, settings: durableSettings(), extensions: [extension] });
  try {
    const root = await host.harness.root(BACKGROUND_CONTEXT, { agent: { ...built.parent, extensions: [extension] } });
    const first = await root.submit({ type: 'input', content: 'hello' }, BACKGROUND_CONTEXT);
    assert.equal((await first.wait(BACKGROUND_CONTEXT)).status, 'done');
    const second = await root.submit({ type: 'input', content: 'again' }, BACKGROUND_CONTEXT);
    assert.equal((await second.wait(BACKGROUND_CONTEXT)).status, 'done');
    assert.equal(roles.length, 2);
    assert.equal(roles[0]![0], 'system');
    assert.equal(roles[1]![0], 'system');
    assert.deepEqual(roles[1]!.filter(role => role !== 'system'), ['user', 'assistant', 'user']);
    const tasks = await host.storage.scanTasks({ conversationId: root.id, status: 'terminal' }, 100, undefined, BACKGROUND_CONTEXT);
    assert.ok(tasks.items.length > 0);
    for (const task of tasks.items) {
      assert.equal(typeof task.startedAt, 'number');
      assert.equal(typeof task.endedAt, 'number');
      assert.ok(task.endedAt! >= task.startedAt!);
    }
  } finally { await host.close(); }
}));

it('providers-only production configuration and extensions without models start with shipped required roles', () => withDirectory(async directory => {
  const { shippedModelRoles, validateModels, parseExtensionSettings } = await import('../src/index.js');
  const production = { providers: config().providers };
  const extensions = parseExtensionSettings({ installed: [], defaultProfile: [] });
  const faux = fauxProvider({ provider: 'openai-codex', api: 'openai-codex-responses' });
  const built = buildModels(production, { provider: faux.provider, roles: extensions.models });
  await validateModels(built);
  assert.equal(built.parent.id, shippedModelRoles.parent.id);
  assert.equal(built.parent.contextWindow, 800000);
  assert.equal(built.compaction.id, shippedModelRoles.compaction.id);
  for (const role of ['workerFast', 'workerStrong'] as const) { assert.equal(built.health[role].reason, 'model_role_missing'); assert.equal(built.roles[role], undefined); }
  const host = await startDurableHost({ storagePath: join(directory, 'durable.sqlite'), lockPath: join(directory, 'owner.sqlite'), models: built.models, settings: durableSettings(), extensions: [] });
  try {
    faux.setResponses([fauxAssistantMessage('started')]);
    const root = await host.harness.root(BACKGROUND_CONTEXT, { agent: built.parent });
    assert.equal((await (await root.submit({ type: 'input', content: 'hello' }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT)).status, 'done');
  } finally { await host.close(); }
}));

it('model role layers override shipped defaults in the configured precedence', () => {
  const faux = fauxProvider({ models: [{ id: 'parent', reasoning: true }, { id: 'file-summary', reasoning: true }, { id: 'extension-summary', reasoning: true }] });
  const built = buildModels({ providers: {}, models: { parent: { provider: faux.provider.id, id: 'parent' }, compaction: { provider: faux.provider.id, id: 'file-summary' } } },
    { provider: faux.provider, roles: { compaction: { provider: faux.provider.id, id: 'extension-summary' } } });
  assert.equal(built.parent.id, 'parent'); assert.equal(built.compaction.id, 'extension-summary');
  assert.equal(built.roles.classifier?.id, 'gpt-6-luna');
});

it('roles sharing a model use independent window clones for generation and compaction thresholds', () => withDirectory(async directory => {
  const { createRuntimeSummarizer, validateModels } = await import('../src/index.js');
  const faux = fauxProvider({ models: [{ id: 'shared', reasoning: true, contextWindow: 100000, maxTokens: 1000 }] });
  const seen: number[] = [];
  faux.setResponses([(_context, _options, _state, model) => { seen.push(model.contextWindow); return fauxAssistantMessage('parent'); },
    (_context, _options, _state, model) => { seen.push(model.contextWindow); return fauxAssistantMessage('summary'); }]);
  const built = buildModels({ providers: {}, models: { parent: { provider: faux.provider.id, id: 'shared', contextWindow: 120000 },
    compaction: { provider: faux.provider.id, id: 'shared', contextWindow: 80000 } } }, { provider: faux.provider });
  await validateModels(built);
  assert.equal(built.registry.getModel(faux.provider.id, 'shared')?.contextWindow, 100000);
  assert.equal(built.models.getModel(built.parent.model.provider, built.parent.model.modelId)?.contextWindow, 120000);
  assert.equal(built.models.getModel(built.compaction.model.provider, built.compaction.model.modelId)?.contextWindow, 80000);
  const host = await startDurableHost({ storagePath: join(directory, 'durable.sqlite'), lockPath: join(directory, 'owner.sqlite'), models: built.models, settings: durableSettings(), extensions: [] });
  try {
    const root = await host.harness.root(BACKGROUND_CONTEXT, { agent: built.parent });
    await (await root.submit({ type: 'input', content: 'hello' }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT);
    await createRuntimeSummarizer(built)({ messages: [], signal: new AbortController().signal });
    assert.deepEqual(seen, [120000, 80000]);
  } finally { await host.close(); }
}));

it('automatic compaction uses the configured parent window instead of the registry window', () => withDirectory(async directory => {
  const { createRegistry, CompactionTask, defineExtension, hook, Harness, UserEntry } = await import('@earendil-works/pi-durable');
  const { validateModels, openDurableStorage } = await import('../src/index.js');
  const faux = fauxProvider({ models: [{ id: 'bounded', reasoning: true, contextWindow: 100000, maxTokens: 100 }] });
  faux.setResponses([fauxAssistantMessage('done')]);
  const built = buildModels({ providers: {}, models: { parent: { provider: faux.provider.id, id: 'bounded', contextWindow: 2000 }, compaction: { provider: faux.provider.id, id: 'bounded', contextWindow: 3000 } } }, { provider: faux.provider });
  await validateModels(built);
  let compactions = 0;
  const extension = defineExtension({ name: 'threshold', hooks: [hook(CompactionTask, { async beforeCompact() { compactions++; return { summary: 'checkpoint' }; } })] });
  const registry = createRegistry(); registry.install(extension);
  const harness = await Harness.open(await openDurableStorage(join(directory, 'durable.sqlite')), { models: built.models, registry,
    settings: { progress: { persistWithinMs: 0 }, compaction: { enabled: true, reserveTokens: 100, keepRecentTokens: 0, backgroundTokens: 0 } } }, BACKGROUND_CONTEXT);
  try {
    const root = await harness.root(BACKGROUND_CONTEXT, { agent: { ...built.parent, extensions: [extension] } });
    await root.commit(async tx => { for (let i = 0; i < 20; i++) await tx.appendEntry(UserEntry, root.id, { model: [{ role: 'user', content: 'word '.repeat(100), timestamp: i }] }); }, BACKGROUND_CONTEXT);
    assert.equal((await (await root.submit({ type: 'input', content: 'Continue' }, BACKGROUND_CONTEXT)).wait(BACKGROUND_CONTEXT)).status, 'done');
    assert.equal(compactions, 1);
  } finally { await harness.close(BACKGROUND_CONTEXT); }
}));

it('the deployment example matches shipped defaults and leaves worker roles unconfigured', async () => {
  const { readFile } = await import('node:fs/promises');
  const { shippedModelRoles } = await import('../src/index.js');
  const example = JSON.parse(await readFile(new URL('../../../deploy/workbench/models.json', import.meta.url), 'utf8'));
  assert.deepEqual(example.models, shippedModelRoles);
  assert.deepEqual(Object.keys(example.providers), ['openai-codex']);
});
