// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import fc from 'fast-check';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { CodingTools } from '@earendil-works/pi-durable/tools';
import { AgentDoc, createRegistry, Harness, MemoryStorage } from '@earendil-works/pi-durable';
import { createAimoCore, IdentityDoc, deferredToolName } from '../../ext-aimo-core/src/index.js';
import { exposureFixture } from '../../ext-aimo-core/test/exposure-fixture.js';
import { identity } from '../../ext-aimo-core/test/helpers.js';
import { ExtensionSettingsFile, ExtensionGateStore, initializeDeferredTools, initializeExistingDeferredTools, parseExtensionSettings } from '../src/composition/index.js';
import { context, inputs, installed } from './composition-helpers.js';

const id = 'host/Grasshopper/GhDocument/write@1';
test('exposure settings validate stable ids and version without affecting profiles or bypassing gates', async () => {
  const core = installed('aimo-core', 0), optional = installed('optional', 10);
  const base = { installed: [core, optional].map(({ manifest }) => ({ package: `@aimo/ext-${manifest.name}`, version: manifest.version, manifest })), defaultProfile: ['aimo-core'] };
  await fc.assert(fc.property(fc.integer({ min: 1, max: 10000 }), fc.boolean(), (version, deferred) => {
    const exposure = { version, deferred: deferred ? [id] : [] };
    assert.deepEqual(parseExtensionSettings({ ...base, exposure }).exposure, exposure);
  }), { seed: 510603, numRuns: 60 });
  for (const exposure of [{ version: 0, deferred: [] }, { version: 1.1, deferred: [] }, { version: 1, deferred: ['write'] }, { version: 1, deferred: [id, id] }, { version: 1 }]) {
    assert.throws(() => parseExtensionSettings({ ...base, exposure }));
  }
  const directory = await mkdtemp(join(import.meta.dirname, '.exposure-'));
  try {
    const path = join(directory, 'extensions.json'), gates = new ExtensionGateStore(join(directory, 'gates'));
    const config = { ...base, exposure: { version: 1, deferred: [id] } };
    await writeFile(path, JSON.stringify(config));
    const descriptors: unknown[] = [];
    const settings = await ExtensionSettingsFile.open({ path, gates, gateInputs: inputs, load: entry => {
      descriptors.push(entry.exposure);
      return entry.manifest.name === 'aimo-core' ? core : optional;
    } });
    assert.deepEqual(descriptors, [config.exposure, undefined]);
    await writeFile(path, JSON.stringify({ ...config, exposure: { version: 2, deferred: [] } }));
    await assert.rejects(settings.reloadDefaultProfile(), /exposure changes require restart/);
    assert.deepEqual(settings.defaultProfile, ['aimo-core']);
    await writeFile(path, JSON.stringify({ ...config, defaultProfile: ['aimo-core', 'optional'] }));
    await assert.rejects(settings.reloadDefaultProfile(), /gate/i);
    assert.deepEqual(settings.defaultProfile, ['aimo-core']);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('real Durable control.addTools activates registered deferred wrappers only after search', async () => {
  const f = await exposureFixture();
  const exposure = { version: 1, deferred: [id] };
  const core = createAimoCore(f.host, { codingTools: CodingTools.tools!, exposure });
  const registry = createRegistry();
  registry.install(CodingTools); registry.install(core);
  const faux = fauxProvider();
  const models = createModels(); models.setProvider(faux.provider);
  const harness = await Harness.open(new MemoryStorage(), { models, registry,
    settings: { progress: { persistWithinMs: 0 }, compaction: { enabled: false }, retry: { enabled: false } },
    conversationCreated: (tx, conversation) => initializeDeferredTools(tx, conversation.id, registry.snapshot(), true),
  }, context);
  try {
    const root = await harness.root(context, { agent: { extensions: [core, CodingTools], model: { provider: faux.provider.id, modelId: faux.getModel().id } },
      init: async (tx, conversationId) => { Object.assign(await tx.doc(IdentityDoc, conversationId), identity); } });
    const wrapper = deferredToolName(id, 1);
    const initial = (await root.agent(context)).tools.map(tool => tool.name);
    assert.equal(initial.length, 15);
    assert.ok(initial.includes('aimo_operations'));
    assert.ok(!initial.includes(wrapper));
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall('aimo_operations', { query: 'write', limit: 1 }, { id: 'search' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage(fauxToolCall(wrapper, { target: { targetRef: 'target', profileKey: 'profile', catalogHash: 'hash', exposureVersion: 1 }, args: { parameters: { value: 3 }, expectedGeneration: 1 } }, { id: 'execute' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage('done'),
    ]);
    assert.equal((await (await root.submit({ type: 'input', content: 'search then execute' }, context)).wait(context)).status, 'done');
    assert.ok((await root.agent(context)).tools.some(tool => tool.name === wrapper));
    const messages = (await root.context(context)).messages;
    const result = messages.find(message => message.role === 'toolResult' && message.toolCallId === 'execute');
    assert.ok(result?.role === 'toolResult');
    assert.equal(result.isError, false);
    assert.equal(f.counts().admissions, 1);
    assert.equal(f.counts().discovery, 0);
    const existing = await harness.createConversation({ ownership: { kind: 'ownerless' }, agent: { extensions: [core, CodingTools] }, init: async (tx, conversationId) => {
      (await tx.doc(AgentDoc, conversationId)).tools = { remove: ['write'] };
    } }, context);
    await initializeExistingDeferredTools(harness, registry.snapshot(), context);
    assert.ok((await root.agent(context)).tools.some(tool => tool.name === wrapper));
    const adopted = (await existing.agent(context)).tools.map(tool => tool.name);
    assert.ok(!adopted.includes(wrapper)); assert.ok(!adopted.includes('write'));
    await harness.commit(tx => initializeDeferredTools(tx, root.id, registry.snapshot(), true), context);
    assert.ok(!(await root.agent(context)).tools.some(tool => tool.name === wrapper));
  } finally { await harness.close(context); await f.close(); }
});
