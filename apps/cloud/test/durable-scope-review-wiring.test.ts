// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { buildModels } from '@aimo/durable-host';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createModels, fauxProvider, fauxAssistantMessage, BACKGROUND_CONTEXT, NodeExecutionEnv } from '../../../packages/durable-host/test/pi-support.js';
import { durableConversationId, runtimeConversationBusy } from '@aimo/durable-host';
import type { DiscoveryResult, Project, ScopeDecisionSource } from '@aimo/contracts';
import type { HostContext } from '@aimo/host-api';
import { ScopeDoc } from '../../../packages/ext-aimo-core/src/documents.js';
import { AiMoSessionService } from '../src/sessions.js';
import { startCloudDurable } from '../src/durable/startup.js';
import { loadDurableExtension } from '../src/durable/extensions.js';
import { DurableConversations } from '../src/durable/conversations.js';
import { createCodexDecisionPort } from '../src/decisions/codex.js';
import { parseDecisionsConfiguration } from '../src/decisions/jev.js';
import { targetIncarnation, targetReference } from '../src/host/target-refs.js';
import { value } from './host-interaction-fixture.js';

test('Durable wiring uses raw project settings and the environment fallback, makes zero advisory requests, and keeps scope decisions with the parent or user', { timeout: 25_000 }, async () => {
  const directory = await mkdtemp(new URL('./.scope-wiring-', import.meta.url).pathname);
  const settingsPath = join(directory, 'extensions.json');
  await writeFile(settingsPath, JSON.stringify({ installed: [{ package: '@aimo/ext-aimo-core', version: '0.1.0',
    manifest: { name: 'aimo-core', version: '0.1.0', order: 0 } }], defaultProfile: ['aimo-core'] }));
  const parent = fauxProvider({ models: [{ id: 'parent' }] }), reviewer = fauxProvider({ provider: 'scope-faux', models: [{ id: 'fast' }] });
  const models = createModels(); models.setProvider(parent.provider); models.setProvider(reviewer.provider);
  const reviewStates: string[] = [];
  const decisions = createCodexDecisionPort(parseDecisionsConfiguration({}), {
    policy: { revision: 'scope', allowed: [{ provider: 'scope-faux', id: 'fast' }],
      presets: { quick: { model: { provider: 'scope-faux', id: 'fast' } } }, tiers: { fast: 'quick' } },
    runtime: async () => ({ getModel: models.getModel.bind(models), hasConfiguredAuth: () => true,
      completeSimple: async (model, context, options) => {
        reviewStates.push(JSON.stringify(context)); return models.completeSimple(model, context, options);
      } }),
  });
  const sessions = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', decisions,
    accounts: [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', google: { email: 'owner@test.invalid' } }],
    piFactory: { history: () => [], open: async () => { throw new Error('Legacy must not open'); } }, experience: false });
  const previous = process.env.AIMO_DEFAULT_APPROVAL_MODE;
  let ports: Awaited<ReturnType<typeof startCloudDurable>> | undefined;
  try {
    const target = { kind: 'router_local' as const, deviceId: 'device' };
    const ref = targetReference(target.deviceId, targetIncarnation(target));
    const observation: DiscoveryResult = {
      targets: { deviceId: 'device', observedAt: new Date().toISOString(), completeness: 'complete', targets: [{ target, availability: 'Ready', displayName: 'Fixture router' }] },
      capabilities: { deviceId: 'device', catalogHash: 'sha256:' + '1'.repeat(64), observedAt: new Date().toISOString(), completeness: 'complete',
        routerStatus: 'Ready', hostStatus: 'NotAdvertised', codeLanes: [], supportsHostContinuation: false, operations: [] },
    };
    sessions.store.put('device', 'device', { device: { deviceId: 'device', ownerPrincipalId: 'owner', displayName: 'Fixture device', connectionState: 'online', connectorVersion: '1' } });
    sessions.store.put('discovery', 'device', observation);
    let discoveryCalls = 0;
    sessions.devices.discover = async () => { discoveryCalls++; return structuredClone(observation); };
    ports = await startCloudDurable({ sessions, dataDirectory: directory, settingsPath,
      models: buildModels({ providers: {}, models: { parent: { provider: parent.provider.id, id: 'parent', thinkingLevel: 'off' }, compaction: { provider: parent.provider.id, id: 'parent', thinkingLevel: 'off' } } }, { registry: models }),
      gateInputs: { coreVersion: '0.1.0', runtimePins: { pi: '1.1.0' }, fixtureSet: 'faux', configuration: 'test' },
      load: loadDurableExtension, onError: error => { throw error; },
      fixture: { async environment(context) { return new Proxy(new NodeExecutionEnv({ cwd: directory }), { get(environment, key) {
        if (key === 'id') return context.conversationId;
        const value = Reflect.get(environment, key); return typeof value === 'function' ? value.bind(environment) : value;
      } }); } },
    });
    const session = sessions.auth.createSession('owner'), actor = sessions.auth.authenticate('aimo_session=' + session.sessionId, undefined);
    const project = sessions.createProject(actor, 'Scope wiring');
    const { settings: _initial, ...withoutSettings } = project;
    sessions.store.put('project', project.projectId, withoutSettings);
    const conversations = new DurableConversations(sessions, ports);
    for (const [environment, explicit, expected] of [[undefined, undefined, 'pending_user'], ['yolo', undefined, 'accepted'], ['yolo', 'ask', 'pending_user'], ['ask', 'yolo', 'accepted']] as const) {
      if (environment === undefined) delete process.env.AIMO_DEFAULT_APPROVAL_MODE; else process.env.AIMO_DEFAULT_APPROVAL_MODE = environment;
      sessions.store.put('project', project.projectId, { ...withoutSettings, ...(explicit ? { settings: { approvalMode: explicit, revision: 1 } } : {}) } satisfies Project);
      const conversation = await conversations.create(actor, project.projectId, { title: 'Mode check', runtime: 'durable-1' });
      const context: HostContext = { tenant: project.projectId, projectId: project.projectId, conversationId: conversation.conversationId, principalId: 'owner' };
      const result = value(await ports.runtime.host.scope.propose(context, { expectedRevision: 0, changes: [{ targetRef: ref, role: 'editable', op: 'add' }] }));
      assert.equal(result.result.decision, expected, JSON.stringify([environment, explicit]));
      if (expected === 'accepted') {
        const scope = await ports.runtime.harness.snapshot(ScopeDoc, durableConversationId(conversations.durableId(conversation.conversationId)), BACKGROUND_CONTEXT);
        assert.deepEqual(scope?.decisionSource, { source: 'yolo' });
      }
    }
    sessions.store.put('project', project.projectId, { ...withoutSettings, settings: { approvalMode: 'ask', revision: 1 } });
    const conversation = await conversations.create(actor, project.projectId, { title: 'Review check', runtime: 'durable-1' });
    const context: HostContext = { tenant: project.projectId, projectId: project.projectId, conversationId: conversation.conversationId, principalId: 'owner' };
    parent.setResponses([fauxAssistantMessage('Ready.'), fauxAssistantMessage('Ready for the latest request.')]);
    const intent = { clientRequestId: 'first', intent: 'Keep the host read-only.', boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] };
    const waitIdle = async () => {
      for (let i = 0; i < 500; i++) {
        if (!await runtimeConversationBusy(ports!.runtime.harness, conversations.durableId(conversation.conversationId))) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error('Faux conversation did not settle');
    };
    await conversations.submit(actor, conversation.conversationId, intent); await waitIdle();
    await conversations.submit(actor, conversation.conversationId, { ...intent, clientRequestId: 'latest', intent: 'Edit the fixture router.' }); await waitIdle();
    const before = discoveryCalls;
    reviewer.setResponses([fauxAssistantMessage('{"option":"approve","confidence":0.97}')]);
    const accepted = value(await ports.runtime.host.scope.propose(context, { expectedRevision: 0, changes: [{ targetRef: ref, role: 'editable', op: 'add' }] }));
    assert.equal(accepted.result.decision, 'pending_user'); assert.equal(discoveryCalls, before);
    assert.deepEqual(reviewStates, []); assert.equal(reviewer.state.callCount, 0);
    assert.equal(accepted.result.decisionSource, undefined);
    const scope = await ports.runtime.harness.snapshot(ScopeDoc, durableConversationId(conversations.durableId(conversation.conversationId)), BACKGROUND_CONTEXT);
    assert.deepEqual(scope?.decisionSource, accepted.result.decisionSource as ScopeDecisionSource);
    assert.deepEqual(sessions.getWorkingSet(actor, conversation.conversationId).decisionSource, accepted.result.decisionSource);
  } finally {
    if (previous === undefined) delete process.env.AIMO_DEFAULT_APPROVAL_MODE; else process.env.AIMO_DEFAULT_APPROVAL_MODE = previous;
    await ports?.close(); await sessions.close(); await rm(directory, { recursive: true, force: true });
  }
});
