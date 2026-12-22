// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { buildModels, durableConversationId, ExtensionGateStore, gateHashes, runtimeConversationBusy } from '@aimo/durable-host';
import { BACKGROUND_CONTEXT, createModels, fauxProvider, fauxAssistantMessage, fauxToolCall, NodeExecutionEnv } from '../../../packages/durable-host/test/pi-support.js';
import { ExperienceState } from '@aimo/ext-aimo-experience';
import { KnowledgeRecall } from '@aimo/ext-aimo-knowledge';
import { AiMoSessionService } from '../src/sessions.js';
import { startCloudDurable } from '../src/durable/startup.js';
import { loadDurableExtension } from '../src/durable/extensions.js';
import { DurableConversations } from '../src/durable/conversations.js';
import { ProjectKnowledge } from '../src/knowledge/service.js';
import type { HostContext } from '@aimo/host-api';

async function eventually(check: () => Promise<boolean>) {
  const deadline = Date.now() + 5000;
  while (!await check()) { assert.ok(Date.now() < deadline, 'Durable memory state did not converge'); await new Promise(resolve => setTimeout(resolve, 20)); }
}

test('real cloud startup keeps core runs free of memory and binds selected tools and automatic capture to the authorized web run', { timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(import.meta.dirname, '.memory-startup-'));
  const settingsPath = join(directory, 'extensions.json');
  const configuration = JSON.parse(await readFile(resolve(import.meta.dirname, '../../../deploy/workbench/extensions.example.json'), 'utf8'));
  await writeFile(settingsPath, JSON.stringify(configuration));
  const parent = fauxProvider({ models: [{ id: 'parent' }] }), fast = fauxProvider({ provider: 'memory-fast', models: [{ id: 'capture' }] });
  const registry = createModels(); registry.setProvider(parent.provider); registry.setProvider(fast.provider);
  const modelConfiguration = { providers: {}, models: { parent: { provider: parent.provider.id, id: 'parent', thinkingLevel: 'off' as const },
    compaction: { provider: parent.provider.id, id: 'parent', thinkingLevel: 'off' as const },
    workerFast: { provider: parent.provider.id, id: 'parent', thinkingLevel: 'off' as const },
    workerDeepSeekFlash: { provider: fast.provider.id, id: 'capture', thinkingLevel: 'off' as const } } };
  const inputs = { coreVersion: '0.1.0', runtimePins: { 'pi-ai': '1.1.0', 'pi-durable': '1.1.0', 'pi-codemode': '1.1.0' }, fixtureSet: 'phase2-memory-v1', configuration: modelConfiguration };
  const gatesDirectory = join(directory, 'gates'), gates = new ExtensionGateStore(gatesDirectory);
  for (const entry of configuration.installed.filter((entry: any) => entry.manifest.name !== 'aimo-core')) await gates.write({ name: entry.manifest.name, version: entry.version,
    hashes: gateHashes(inputs), results: { safetyViolations: 0, deliveryPassed: true, parityPassed: true, everyTaskUsesFeature: true } });
  const sessions = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000',
    accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', google: { email: 'owner@test.invalid' } }],
    experience: { enabled: true, backfill: false }, piFactory: { history: () => [], open: async () => { throw new Error('Legacy must not open'); } } });
  const knowledge = new ProjectKnowledge(sessions.store, sessions.auth, sessions.artifacts, { python: 'fixture', database: 'fixture', cache: 'fixture', model: 'fixture', revision: 'fixture', dimension: 3 }, {
    async request<T>(action: string): Promise<T> { assert.equal(action, 'search'); return { results: [] } as T; }, close() {},
  });
  Object.assign(sessions, { knowledge });
  const errors: unknown[] = [], observedRuns: string[] = [];
  let ports: Awaited<ReturnType<typeof startCloudDurable>> | undefined;
  try {
    assert.equal(sessions.experience!.autoCapture, false, 'legacy-free construction has no model port yet');
    ports = await startCloudDurable({ sessions, dataDirectory: directory, settingsPath, gatesDirectory, gateInputs: inputs,
      models: buildModels(modelConfiguration, { registry }), load: async (...args) => {
        const entry = await loadDurableExtension(...args);
        return entry.manifest.name === 'aimo-knowledge' ? { ...entry, onRunStart: async (_harness, _id, runId) => { observedRuns.push(runId); } } : entry;
      }, onError: error => errors.push(error),
      fixture: { async environment(context) { return new Proxy(new NodeExecutionEnv({ cwd: directory }), { get(env, key) {
        if (key === 'id') return context.conversationId;
        const value = Reflect.get(env, key); return typeof value === 'function' ? value.bind(env) : value;
      } }); } },
    });
    const login = sessions.auth.createSession('owner'), actor = sessions.auth.authenticate('aimo_session=' + login.sessionId, undefined);
    const project = sessions.createProject(actor, 'Memory fixture');
    assert.equal(sessions.experience!.libraries(actor).autoCapture, true, 'the Web library response reflects the validated Durable model');
    const conversations = new DurableConversations(sessions, ports);
    const conversation = await conversations.create(actor, project.projectId, { title: 'Memory', runtime: 'durable-1' });
    const id = conversations.durableId(conversation.conversationId), durableId = durableConversationId(id);
    const context: HostContext = { tenant: project.projectId, projectId: project.projectId, conversationId: conversation.conversationId, principalId: 'owner' };
    const input = { clientRequestId: 'core-request', intent: 'facade spacing', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] };
    parent.setResponses([fauxAssistantMessage('Core answer')]);
    const coreRun = await conversations.submit(actor, conversation.conversationId, input);
    await eventually(async () => !await runtimeConversationBusy(ports!.runtime.harness, id));
    await ports.runtimeStart.read(context, id);
    assert.equal(await ports.runtime.harness.snapshot(ExperienceState, durableId, BACKGROUND_CONTEXT), undefined);
    assert.equal(await ports.runtime.harness.snapshot(KnowledgeRecall, durableId, BACKGROUND_CONTEXT), undefined);
    assert.equal(sessions.experience!.receipt(coreRun.runId), undefined); assert.equal(fast.state.callCount, 0); assert.deepEqual(observedRuns, [], 'unselected contributed observers do not run');
    await conversations.configure(actor, conversation.conversationId, { expectedRevision: 0, extensions: ['aimo-core', 'aimo-knowledge', 'aimo-experience'] });
    parent.setResponses([fauxAssistantMessage(fauxToolCall('aimo_knowledge', { action: 'search', query: 'facade' }, { id: 'knowledge' }), { stopReason: 'toolUse' }), fauxAssistantMessage('Selected answer')]);
    fast.setResponses([fauxAssistantMessage(JSON.stringify({ entries: [{ key: 'facade-method', kind: 'method', title: 'Facade spacing', summary: 'facade spacing method', facts: [], general: false, confidence: 0.9 }] }))]);
    const selectedRun = await conversations.submit(actor, conversation.conversationId, { ...input, clientRequestId: 'selected-request' });
    await eventually(async () => {
      await ports!.runtimeStart.read(context, id);
      return (await ports!.runtime.harness.snapshot(ExperienceState, durableId, BACKGROUND_CONTEXT))?.runs[selectedRun.runId]?.capture?.state === 'captured';
    });
    const recalled = await ports.runtime.harness.snapshot(KnowledgeRecall, durableId, BACKGROUND_CONTEXT);
    assert.ok(recalled?.recalls.knowledge);
    assert.equal(sessions.experience!.receipt(selectedRun.runId)?.entryIds.length, 1); assert.equal(fast.state.callCount, 1); assert.ok(observedRuns.includes(selectedRun.runId), 'selected installed extensions can contribute a generic observer');
    assert.equal((await conversations.read(actor, conversation.conversationId)).currentRun?.runId, selectedRun.runId);
    const replay = await conversations.submit(actor, conversation.conversationId, { ...input, clientRequestId: 'selected-request' });
    assert.equal(replay.runId, selectedRun.runId); assert.equal(fast.state.callCount, 1);
    assert.deepEqual(errors, []);
  } finally { await ports?.close?.(); await sessions.close(); await rm(directory, { recursive: true, force: true }); }
});
