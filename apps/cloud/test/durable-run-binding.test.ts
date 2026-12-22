// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { buildModels } from '@aimo/durable-host';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createModels, fauxProvider, fauxAssistantMessage, fauxToolCall, BACKGROUND_CONTEXT, NodeExecutionEnv } from '../../../packages/durable-host/test/pi-support.js';
import { runtimeConversationBusy } from '@aimo/durable-host';
import type { DiscoveryResult } from '@aimo/contracts';
import type { HostContext } from '@aimo/host-api';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { AiMoSessionService } from '../src/sessions.js';
import { startCloudDurable } from '../src/durable/startup.js';
import { loadDurableExtension } from '../src/durable/extensions.js';
import { DurableConversations } from '../src/durable/conversations.js';
import { createCodexDecisionPort } from '../src/decisions/codex.js';
import { parseDecisionsConfiguration } from '../src/decisions/jev.js';
import { targetIncarnation, targetReference } from '../src/host/target-refs.js';
import { value } from './host-interaction-fixture.js';

// Shape from the second production run: an accepted editable Rhino snapshot, a valid read,
// and several conversation-owned generations between submission and aimo_execute.
test('a read after scope approval and generation handoffs uses the original authorized web run', { timeout: 25_000 }, async () => {
  const directory = await mkdtemp(new URL('./.run-binding-', import.meta.url).pathname);
  const settingsPath = join(directory, 'extensions.json');
  await writeFile(join(directory, 'notes.txt'), 'Fixture notes');
  await writeFile(settingsPath, JSON.stringify({ installed: [{ package: '@aimo/ext-aimo-core', version: '0.1.0',
    manifest: { name: 'aimo-core', version: '0.1.0', order: 0 } }], defaultProfile: ['aimo-core'] }));
  const parent = fauxProvider({ models: [{ id: 'parent' }] });
  const reviewer = fauxProvider({ provider: 'scope-review-faux', models: [{ id: 'fast' }] });
  const models = createModels(); models.setProvider(parent.provider); models.setProvider(reviewer.provider);
  const decisions = createCodexDecisionPort(parseDecisionsConfiguration({}), {
    policy: { revision: 'fixture', allowed: [{ provider: reviewer.provider.id, id: 'fast' }],
      presets: { quick: { model: { provider: reviewer.provider.id, id: 'fast' } } }, tiers: { fast: 'quick' } },
    runtime: async () => ({ getModel: models.getModel.bind(models), hasConfiguredAuth: () => true, completeSimple: models.completeSimple.bind(models) }),
  });
  const sessions = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', decisions,
    accounts: [{ principalId: 'owner', accountName: 'fixture', displayName: 'Fixture', google: { email: 'fixture@test.invalid' } }],
    piFactory: { history: () => [], open: async () => { throw new Error('Legacy must not open'); } }, experience: false });
  let ports: Awaited<ReturnType<typeof startCloudDurable>> | undefined;
  try {
    const target = { kind: 'host_selector' as const, deviceId: 'device', targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const,
      hostInstanceId: '00000000-0000-4000-8000-000000000001', documentId: '00000000-0000-4000-8000-000000000002', targetGeneration: 0 };
    const targetRef = targetReference(target.deviceId, targetIncarnation(target));
    const observation: DiscoveryResult = { targets: { deviceId: 'device', observedAt: null, completeness: 'complete',
      targets: [{ target, availability: 'Ready', displayName: 'Untitled Rhino document' }] },
      capabilities: { deviceId: 'device', catalogHash: 'sha256:' + '1'.repeat(64), observedAt: null, completeness: 'complete',
        routerStatus: 'Ready', hostStatus: 'Ready', codeLanes: ['CSharpCode'], supportsHostContinuation: false,
        operations: [{ name: 'get_document_summary', version: '1.0.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument',
          description: 'Document summary', mutability: 'read_only', fileParameterPointers: [], parameterSchema: { type: 'object', additionalProperties: false } }] } };
    sessions.store.put('device', 'device', { device: { deviceId: 'device', ownerPrincipalId: 'owner', displayName: 'Fixture', connectionState: 'online', connectorVersion: '1' } });
    let discoveries = 0;
    sessions.devices.observed = () => structuredClone(observation);
    sessions.devices.discover = async () => { discoveries++; return structuredClone(observation); };
    sessions.devices.submit = async () => { throw new Error('No real Connector dispatch allowed'); };
    const errors: unknown[] = [];
    ports = await startCloudDurable({ sessions, dataDirectory: directory, settingsPath,
      models: buildModels({ providers: {}, models: { parent: { provider: parent.provider.id, id: 'parent', thinkingLevel: 'off' }, compaction: { provider: parent.provider.id, id: 'parent', thinkingLevel: 'off' } } }, { registry: models }),
      gateInputs: { coreVersion: '0.1.0', runtimePins: { pi: '1.1.0' }, fixtureSet: 'faux', configuration: 'test' },
      load: loadDurableExtension, onError: error => errors.push(error),
      fixture: { async environment(context) { return new Proxy(new NodeExecutionEnv({ cwd: directory }), { get(environment, key) {
        if (key === 'id') return context.conversationId;
        const value = Reflect.get(environment, key); return typeof value === 'function' ? value.bind(environment) : value;
      } }); } },
    });
    const login = sessions.auth.createSession('owner');
    const actor = sessions.auth.authenticate('aimo_session=' + login.sessionId, undefined);
    const project = sessions.createProject(actor, 'Run binding fixture');
    sessions.store.put('project', project.projectId, { ...project, settings: { ...project.settings, approvalMode: 'yolo', revision: 1 } });
    const conversations = new DurableConversations(sessions, ports);
    const conversation = await conversations.create(actor, project.projectId, { title: 'Run binding', runtime: 'durable-1' });
    const context: HostContext = { tenant: project.projectId, projectId: project.projectId, conversationId: conversation.conversationId, principalId: 'owner' };
    reviewer.setResponses([fauxAssistantMessage('{"option":"approve","confidence":0.99}')]);
    const scope = value(await ports.runtime.host.scope.propose(context, { expectedRevision: 0, changes: [{ targetRef, role: 'editable', op: 'add' }] }));
    assert.equal(scope.result.decision, 'accepted');
    const input = { targetRef, call: { kind: 'operation' as const, name: 'get_document_summary', version: '1.0.0', parameters: {} } };
    parent.setResponses([
      ...Array.from({ length: 4 }, (_, index) => fauxAssistantMessage([fauxToolCall('read', { path: join(directory, 'notes.txt') }, { id: `read-${index}` })], { stopReason: 'toolUse' })),
      fauxAssistantMessage([fauxToolCall('aimo_execute', input, { id: 'summary' })], { stopReason: 'toolUse' }),
      fauxAssistantMessage('Read admitted.'),
    ]);
    const before = discoveries;
    const receipt = await conversations.submit(actor, conversation.conversationId, { clientRequestId: 'request', intent: 'Read the document summary.',
      boardId: project.defaultBoardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    for (let index = 0; await runtimeConversationBusy(ports.runtime.harness, conversations.durableId(conversation.conversationId)); index++) {
      assert.ok(index < 500, 'Faux generation did not settle');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const records = sessions.store.all<ExecutionRecord>('execution');
    assert.equal(records.length, 1, 'The valid read must allocate exactly one execution');
    assert.equal(records[0]!.submit.runId, receipt.runId);
    assert.equal(sessions.store.require<RunRecord>('run', receipt.runId).principalId, 'owner');
    assert.equal(sessions.store.get<string>('durable_task_run', records[0]!.submit.agentId), receipt.runId);
    assert.equal(discoveries, before, 'Admission uses cached snapshot targets without discovery');
    assert.equal(parent.state.callCount, 6);
    const missing = value(await ports.runtime.host.admission.prepare(context, { taskId: 'unbound', callId: 'missing-binding' }, input));
    const refused = await ports.runtime.host.admission.admit(context, missing);
    assert.equal(refused.ok, false);
    if (!refused.ok) { assert.equal(refused.error.code, 'not_found'); assert.match(refused.error.message, /durable_task_run/); }
    assert.equal(sessions.store.all('execution').length, 1);
    const another = value(await ports.runtime.host.admission.prepare(context, { taskId: records[0]!.submit.agentId, callId: 'after-refusal' }, input));
    assert.equal((await ports.runtime.host.admission.admit(context, another)).ok, true, 'A pre-allocation refusal does not fence unrelated calls');
    assert.deepEqual(errors, []);
  } finally { await ports?.close(); await sessions.close(); await rm(directory, { recursive: true, force: true }); }
});
