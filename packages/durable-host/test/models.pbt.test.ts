// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fauxAssistantMessage, fauxProvider, InMemoryCredentialStore } from '@earendil-works/pi-ai';
import type { Provider } from '@earendil-works/pi-ai/models';
import { buildModels, validateModels, modelRoles, createRuntimeSummarizer, FileModelCredentials, shippedModelRoles } from '../src/index.js';
import type { ModelRole, ModelRolesConfig, AimoModelsConfig } from '../src/index.js';
import { withDirectory } from './helpers.js';
import { join } from 'node:path';
import { writeFile, readFile, stat } from 'node:fs/promises';

function fixture(failing?: ModelRole) {
  const roles: ModelRolesConfig = {};
  const providers: Provider[] = [];
  for (const role of modelRoles) {
    const faux = fauxProvider({ provider: `fixture-${role}`, models: [{ id: `model-${role}`, input: ['text', 'image'], reasoning: true, contextWindow: 100000, maxTokens: 1000 }] });
    roles[role] = { provider: faux.provider.id, id: `model-${role}`, thinkingLevel: 'high' };
    providers.push(role === failing ? { ...faux.provider, auth: { apiKey: { name: 'Unavailable fixture', async resolve() { return undefined; } } } } : faux.provider);
  }
  return { config: { providers: {}, models: roles } satisfies AimoModelsConfig, providers };
}
for (const role of modelRoles) test(`startup validates ${role} auth independently`, async () => {
  const f = fixture(role);
  const built = buildModels(f.config, { providers: f.providers });
  if (role === 'parent' || role === 'compaction') await assert.rejects(validateModels(built), new RegExp(`Required model role ${role}: model_auth_unavailable`));
  else {
    await validateModels(built);
    assert.equal(built.health[role].available, false);
    assert.equal(built.health[role].reason, 'model_auth_unavailable');
    assert.throws(() => built.resolve(role), /Model role unavailable/);
    for (const other of modelRoles.filter(other => other !== role)) assert.equal(built.health[other].available, true);
  }
});

let seed = 0x5331;
const random = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
test('S3: every synthetic provider/model choice resolves exactly, including extension overrides and revisions', async () => {
  for (let i = 0; i < 100; i++) {
    const id = `arbitrary-${i}-${random(10000)}`;
    const providerId = `provider-${i}`;
    const faux = fauxProvider({ provider: providerId, models: [{ id, input: ['text', 'image'], reasoning: true, contextWindow: 200000, maxTokens: 1000 }] });
    const roles = Object.fromEntries(modelRoles.map(role => [role, { provider: providerId, id, thinkingLevel: random(2) ? 'high' : 'off', contextWindow: 1000 + random(190000) }])) as ModelRolesConfig;
    const configured: AimoModelsConfig = { providers: {}, models: roles };
    const before = JSON.stringify(configured);
    const built = buildModels(configured, { provider: faux.provider });
    await validateModels(built);
    for (const role of modelRoles) {
      const resolved = built.resolve(role);
      assert.deepEqual({ role: resolved.role, provider: resolved.provider, id: resolved.id, configRevision: resolved.configRevision },
        { role, provider: providerId, id, configRevision: built.configRevision });
      assert.equal(built.models.getModel(resolved.model.provider, resolved.model.modelId)?.id, id);
      assert.equal(built.models.getModel(resolved.model.provider, resolved.model.modelId)?.contextWindow, roles[role]!.contextWindow);
      assert.equal(built.health[role].available, true);
      const missing = { ...roles }; delete missing[role];
      const absent = buildModels({ ...configured, models: missing }, { provider: faux.provider });
      if (role in shippedModelRoles) assert.equal(absent.roles[role]?.id, shippedModelRoles[role as keyof typeof shippedModelRoles].id);
      else { assert.throws(() => absent.resolve(role), /Model role unavailable/); assert.equal(absent.health[role].reason, 'model_role_missing'); }
    }
    const overridden = buildModels(configured, { provider: faux.provider, roles: { compaction: { provider: providerId, id, thinkingLevel: 'low' } } });
    assert.equal(overridden.compaction.thinkingLevel, 'low');
    assert.notEqual(overridden.configRevision, built.configRevision);
    assert.equal(JSON.stringify(configured), before);
  }
});

test('S3: invalid modalities, context and thinking disable optional roles and fail required roles without fallback', () => {
  for (const role of modelRoles) for (const mutation of [{ id: 'missing' }, { contextWindow: 0 }, { contextWindow: 999 }, { thinkingLevel: 'unsupported' }]) {
    const f = fixture();
    const config = { ...f.config, models: { ...f.config.models, [role]: { ...f.config.models[role], ...mutation } } } as AimoModelsConfig;
    if (role === 'parent' || role === 'compaction') assert.throws(() => buildModels(config, { providers: f.providers }), /Required model role/);
    else { const built = buildModels(config, { providers: f.providers }); assert.throws(() => built.resolve(role), /Model role unavailable/); assert.equal(built.health.parent.reason, 'authentication_unchecked'); }
  }
  const f = fixture();
  const visual = f.providers.find(provider => provider.id === f.config.models.visualReview!.provider)!;
  const textOnly = { ...visual, getModels: () => visual.getModels().map(model => ({ ...model, input: ['text' as const] })), getAllModels: undefined };
  const built = buildModels(f.config, { providers: f.providers.map(provider => provider.id === visual.id ? textOnly : provider) });
  assert.equal(built.health.visualReview.reason, 'model_image_input_required');
  assert.throws(() => built.resolve('visualReview'), /Model role unavailable/);
});

test('S3: compaction dispatches the configured role and reports its exact persistence identity', async () => {
  const faux = fauxProvider({ provider: 'custom-summary', models: [{ id: 'first', contextWindow: 100000, maxTokens: 1000 }, { id: 'second', contextWindow: 100000, maxTokens: 1000 }] });
  let requested: string | undefined;
  faux.setResponses([(_context, _options, _state, model) => { requested = model.id; return fauxAssistantMessage('configured summary'); }]);
  const built = buildModels({ providers: {}, models: { parent: { provider: faux.provider.id, id: 'first' }, compaction: { provider: faux.provider.id, id: 'second' } } }, { provider: faux.provider });
  await validateModels(built);
  const summarize = createRuntimeSummarizer(built);
  assert.equal(await summarize({ messages: [], signal: new AbortController().signal }), 'configured summary');
  assert.equal(requested, 'second');
  assert.equal(summarize.role.role, 'compaction');
  assert.equal(summarize.role.id, 'second');
  assert.equal(summarize.role.configRevision, built.configRevision);
});

test('configured credentials are independent of the legacy runtime and preserve concurrent OAuth updates', () => withDirectory(async directory => {
  const path = join(directory, 'auth.json');
  await writeFile(path, JSON.stringify({ fixture: { type: 'oauth', access: 'fixture', refresh: 'fixture', expires: 0 } }), { mode: 0o600 });
  const a = new FileModelCredentials(path), b = new FileModelCredentials(path);
  await Promise.all(Array.from({ length: 30 }, (_, i) => (i % 2 ? a : b).modify('fixture', async current => ({ ...current!, expires: (current?.type === 'oauth' ? current.expires : 0) + 1 }))));
  const credential = await a.read('fixture');
  assert.equal(credential?.type, 'oauth');
  assert.equal(credential?.type === 'oauth' ? credential.expires : 0, 30);
  assert.deepEqual(await b.list(), [{ providerId: 'fixture', type: 'oauth' }]);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal(JSON.parse(await readFile(path, 'utf8')).fixture.expires, 30);
  const memory = new InMemoryCredentialStore();
  await memory.modify('fixture-parent', async () => ({ type: 'api_key', key: 'offline' }));
  await a.delete('fixture'); assert.equal(await b.read('fixture'), undefined);
}));


test('classifier roles accept dedicated native classifiers and never redirect to chat', async () => {
  const f = fixture();
  const providerId = f.config.models.classifier!.provider;
  const original = f.providers.find(provider => provider.id === providerId)!;
  const baseline = original.getModels()[0]!;
  const classifier = { ...baseline, type: 'classifier' as const, api: 'fixture-classifier' };
  const provider: Provider = { ...original, getModels: () => [], getAllModels: () => [classifier], async classify() { throw new Error('No classifier request in a configuration test'); } };
  const built = buildModels(f.config, { providers: f.providers.map(entry => entry.id === providerId ? provider : entry),
    roles: { classifier: { provider: providerId, id: baseline.id } } });
  await validateModels(built);
  assert.equal(built.resolve('classifier').type, 'classifier');
  assert.equal(built.resolve('classifier').id, baseline.id);
  assert.equal(built.models.getModel(providerId, baseline.id), undefined);
});

test('lost credential locks preserve the stored token and the replacement owner lock', () => withDirectory(async directory => {
  const { rmdir, mkdir } = await import('node:fs/promises');
  const { setTimeout: delay } = await import('node:timers/promises');
  const path = join(directory, 'auth.json');
  await writeFile(path, JSON.stringify({ fixture: { type: 'api_key', key: 'original' } }));
  const credentials = new FileModelCredentials(path);
  await assert.rejects(credentials.modify('fixture', async () => {
    await rmdir(path + '.lock'); await delay(5); await mkdir(path + '.lock');
    return { type: 'api_key', key: 'replacement' };
  }), /lock was lost/);
  assert.deepEqual(await credentials.read('fixture'), { type: 'api_key', key: 'original' });
  assert.equal((await stat(path + '.lock')).isDirectory(), true);
}));

test('model configuration keeps chat and classifier entries with the same native id distinct', async () => {
  const faux = fauxProvider({ provider: 'dual', models: [{ id: 'same-id', reasoning: true, contextWindow: 100000, maxTokens: 1000 }] });
  const chat = faux.getModel();
  const classifier = { ...chat, type: 'classifier' as const, api: 'dual-classifier', contextWindow: 200000 };
  const provider: Provider = { ...faux.provider, getAllModels: () => [chat, classifier], async classify() { throw new Error('No classifier request in a configuration test'); } };
  const built = buildModels({ providers: { dual: { models: [
    { id: 'same-id', type: 'chat', contextWindow: 150000 }, { id: 'same-id', type: 'classifier', contextWindow: 250000 },
  ] } }, models: { parent: { provider: 'dual', id: 'same-id' }, compaction: { provider: 'dual', id: 'same-id' }, classifier: { provider: 'dual', id: 'same-id' } } }, { provider });
  await validateModels(built);
  assert.equal(built.resolve('parent').contextWindow, 150000);
  assert.equal(built.resolve('classifier').type, 'classifier');
  assert.equal(built.resolve('classifier').contextWindow, 250000);
  assert.equal(built.models.getModel('dual', 'same-id')?.api, chat.api);
  assert.equal(built.models.getModelOfType('classifier', 'dual', 'same-id')?.api, classifier.api);
});
