// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createModels } from '../../../packages/durable-host/test/pi-support.js';
import { fauxProvider, fauxAssistantMessage, fauxToolCall } from '../../../packages/durable-host/test/pi-support.js';
import { BACKGROUND_CONTEXT } from '../../../packages/durable-host/test/pi-support.js';
import { NodeExecutionEnv } from '../../../packages/durable-host/test/pi-support.js';
import { buildModels, RuntimeModelRoles, RuntimeStatus, RuntimeReceipts, durableConversationId, runtimeConversationBusy } from '../../../packages/durable-host/src/index.js';
import { startCloudDurable, type CloudDurableStartupOptions } from '../src/durable/startup.js';
import { loadDurableExtension } from '../src/durable/extensions.js';
import { aimoDocuments } from '../../../packages/ext-aimo-core/src/documents.js';
import { CloudHttp } from '../src/http.js';
import { DurableConversations } from '../src/durable/conversations.js';
import { AiMoSessionService } from '../src/sessions.js';
import { targetIncarnation, targetReference } from '../src/host/target-refs.js';
import type { ExecutionRecord } from '../src/records.js';
import { assertContract } from '@aimo/contracts';
import type { DiscoveryResult, DeviceEnvelope, ExecutionResult, ExecutionSubmit } from '@aimo/contracts';
import type { HostContext } from '@aimo/host-api';

const eventually = async (check: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 500; i++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error('Integration condition did not settle.');
};

test('Durable preload → execute → restart → gateway transaction → progress/passive receipt → complete', { timeout: 25_000 }, async () => {
  const directory = await mkdtemp(new URL('./.integrator-', import.meta.url).pathname);
  const settingsPath = join(directory, 'extensions.json');
  await writeFile(settingsPath, JSON.stringify({ installed: [{ package: '@aimo/ext-aimo-core', version: '0.1.0',
    manifest: { name: 'aimo-core', version: '0.1.0', order: 0 } }], defaultProfile: ['aimo-core'] }));
  const faux = fauxProvider({ models: [{ id: 'parent', input: ['text', 'image'], reasoning: true }] });
  const models = createModels(); models.setProvider(faux.provider);
  const accounts = [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', google: { email: 'owner@test.invalid' } }];
  const legacy = { history: () => [], open: async () => { throw new Error('Legacy runtime must not open this conversation.'); } };
  let sessions = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts, piFactory: legacy, experience: false });
  let ports: Awaited<ReturnType<typeof startCloudDurable>> | undefined;
  let http: CloudHttp | undefined;
  let discoveryCalls = 0, effects = 0;
  const errors: unknown[] = [];
  const transport: DeviceEnvelope[] = [];
  const target = { kind: 'router_local' as const, deviceId: 'device' };
  const ref = targetReference('device', targetIncarnation(target));
  const observation: DiscoveryResult = {
    targets: { deviceId: 'device', observedAt: new Date().toISOString(), completeness: 'complete',
      targets: [{ target, availability: 'Ready', displayName: 'Router', observation: { state: 'available', observedAt: new Date().toISOString() } }] },
    capabilities: { deviceId: 'device', catalogHash: 'sha256:' + '1'.repeat(64), observedAt: new Date().toISOString(),
      completeness: 'complete', routerStatus: 'Ready', hostStatus: 'NotAdvertised', codeLanes: [], supportsHostContinuation: false,
      operations: [{ name: 'read', version: '1', source: 'router', targetKind: 'Any', scope: 'Host', mutability: 'read_only',
        description: 'Read host state', fileParameterPointers: [], parameterSchema: { type: 'object', additionalProperties: false } }] },
  };
  const connect = () => {
    sessions.store.put('device', 'device', { device: { deviceId: 'device', ownerPrincipalId: 'owner', displayName: 'Fixture device',
      connectionState: 'online', connectionEpoch: 'fixture-epoch', connectorVersion: '1', observedAt: observation.targets.observedAt } });
    sessions.store.put('discovery', 'device', observation);
    const connection = { deviceId: 'device', epoch: 'fixture-epoch', discoveryGeneration: 0, lastSeen: Date.now(),
      capabilities: { maxConcurrentExecutions: 1, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false },
      knownExecutions: new Set<string>(), commands: new Map(), socket: { readyState: 1,
        send(raw: string): void {
          const message = JSON.parse(raw) as DeviceEnvelope; transport.push(message);
          if (message.kind === 'execution.submit') effects++;
          if (message.kind === 'discovery.request') {
            discoveryCalls++;
            const receive = (sessions.devices as unknown as { receive(connection: unknown, envelope: DeviceEnvelope): void }).receive.bind(sessions.devices);
            receive(connection, assertContract<DeviceEnvelope>('DeviceEnvelope', { schemaVersion: 'aimo/v1', kind: 'discovery.result',
              commandId: message.commandId, connectionEpoch: connection.epoch, sentAt: new Date().toISOString(), payload: structuredClone(observation) }));
          }
        },
        close() {}, terminate() {} } };
    (sessions.devices as unknown as { connections: Map<string, unknown> }).connections.set('device', connection);
    return connection;
  };
  const configuration = (): CloudDurableStartupOptions => ({ sessions, dataDirectory: directory, settingsPath,
    models: buildModels({ providers: {}, models: { parent: { provider: faux.provider.id, id: 'parent', thinkingLevel: 'high' },
      compaction: { provider: faux.provider.id, id: 'parent', thinkingLevel: 'medium' } } }, { registry: models }),
    gateInputs: { coreVersion: '0.1.0', runtimePins: { pi: '1.1.0' }, fixtureSet: 'faux', configuration: 'test' },
    load: loadDurableExtension, onError: error => errors.push(error),
    fixture: { async environment(context) {
      return new Proxy(new NodeExecutionEnv({ cwd: directory }), { get(environment, key) {
        if (key === 'id') return context.conversationId;
        const value = Reflect.get(environment, key); return typeof value === 'function' ? value.bind(environment) : value;
      } });
    } },
  });
  try {
    let connection = connect();
    ports = await startCloudDurable(configuration());
    let authSession = sessions.auth.createSession('owner');
    let actor = sessions.auth.authenticate('aimo_session=' + authSession.sessionId, undefined);
    const project = sessions.createProject(actor, 'Faux project');
    let conversations = new DurableConversations(sessions, ports);
    const conversation = await conversations.create(actor, project.projectId, { title: 'Durable integration', runtime: 'durable-1', selectedTarget: target });
    const context: HostContext = { tenant: project.projectId, projectId: project.projectId, conversationId: conversation.conversationId, principalId: 'owner' };
    const durableId = conversations.durableId(conversation.conversationId);
    const initialSnapshot = await ports.snapshot.read(context); assert.ok(initialSnapshot.ok);
    const snapshot = initialSnapshot.value.document;
    assert.equal(discoveryCalls, 1);
    faux.setResponses([
      transcript => {
        assert.match(JSON.stringify(transcript), new RegExp(snapshot.contentHash));
        return fauxAssistantMessage(fauxToolCall('aimo_execute', { targetRef: ref, call: { kind: 'operation', name: 'read', version: '1' } }, { id: 'execute' }), { stopReason: 'toolUse' });
      },
      fauxAssistantMessage('Execution admitted.'),
    ]);
    const intent = { clientRequestId: 'first', intent: 'Read the host', boardId: project.defaultBoardId, expectedBoardRevision: 0,
      inputArtifactRefs: [], selectionRefs: [], annotations: [] };
    await conversations.submit(actor, conversation.conversationId, intent);
    await eventually(async () => (await ports!.runtime.harness.snapshot(RuntimeStatus, durableConversationId(durableId), BACKGROUND_CONTEXT))?.state === 'idle');
    assert.equal(ports.runtime.services.ledger.links().length, 1);
    await ports.runtime.services.outboxes.drain();
    const executionId = ports.runtime.services.ledger.links()[0]!.executionId;
    const sent = transport.find(message => message.kind === 'execution.submit'); assert.ok(sent);
    assert.equal(effects, 1); assert.equal(discoveryCalls, 1);
    await conversations.stop(actor, conversation.conversationId);
    assert.equal(sessions.store.require<ExecutionRecord>('execution', executionId).cancelRequested, false);
    const lateExecution = sessions.store.require<ExecutionRecord>('execution', executionId);
    const lateResult: ExecutionResult = { sourceEvidence: 'router_response',
      snapshot: { ...lateExecution.snapshot, revision: 1, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete' },
      report: { success: true, status: 'succeeded', code: '', summary: 'Late result', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [] } };
    const lateEnvelope = { schemaVersion: 'aimo/v1', kind: 'execution.result', commandId: sent.commandId, connectionEpoch: connection.epoch,
      sentAt: new Date().toISOString(), payload: lateResult } as DeviceEnvelope;
    const beforeShutdown = sessions.devices.durableSettlement;
    await ports.runtime.harness.commit(async tx => { (await tx.doc(RuntimeModelRoles, durableConversationId(durableId))).roles = {}; }, BACKGROUND_CONTEXT);
    const closing = ports.close();
    assert.equal(sessions.devices.durableSettlement, beforeShutdown);
    assert.throws(() => (sessions.devices as unknown as { receive(connection: unknown, envelope: DeviceEnvelope): void }).receive(connection, lateEnvelope),
      (error: unknown) => (error as { error?: { code: string } }).error?.code === 'service_stopping');
    assert.equal(transport.filter(message => message.kind === 'result.stored').length, 0);
    assert.equal(sessions.store.all('notification_outbox').length, 0);
    await closing; ports = undefined;
    sessions.store.db.prepare('UPDATE durable_conversations SET durable_id=NULL WHERE conversation_id=?').run(conversation.conversationId);
    await sessions.close();
    sessions = new AiMoSessionService({ dataDirectory: directory, publicUrl: 'http://127.0.0.1:3000', accounts, piFactory: legacy, experience: false });
    connection = connect();
    connection.knownExecutions.add(executionId);
    ports = await startCloudDurable(configuration());
    assert.equal(new DurableConversations(sessions, ports).durableId(conversation.conversationId), durableId);
    authSession = sessions.auth.createSession('owner'); actor = sessions.auth.authenticate('aimo_session=' + authSession.sessionId, undefined);
    conversations = new DurableConversations(sessions, ports);
    assert.equal(discoveryCalls, 1); assert.equal(effects, 1);
    const recoveredSnapshot = await ports.snapshot.read(context); assert.ok(recoveredSnapshot.ok);
    assert.equal(recoveredSnapshot.value.document.contentHash, snapshot.contentHash);
    const execution = sessions.store.require<ExecutionRecord>('execution', executionId);
    const result: ExecutionResult = { sourceEvidence: 'router_response',
      snapshot: { ...execution.snapshot, routerRunId: '00000000-0000-4000-8000-000000000001', revision: 1, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete' },
      report: { success: true, status: 'succeeded', code: '', summary: 'Read complete', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [] } };
    assertContract('ExecutionResult', result);
    const receive = (sessions.devices as unknown as { receive(connection: unknown, envelope: DeviceEnvelope): void }).receive.bind(sessions.devices);
    const settlementHook = sessions.devices.durableSettlement!;
    sessions.devices.durableSettlement = record => { settlementHook(record); throw new Error('Crash in gateway transaction'); };
    const envelope = { schemaVersion: 'aimo/v1', kind: 'execution.result', commandId: sent.commandId, connectionEpoch: connection.epoch,
      sentAt: new Date().toISOString(), payload: result } as DeviceEnvelope;
    assert.throws(() => receive(connection, envelope), /Crash in gateway transaction/);
    assert.equal(sessions.store.require<ExecutionRecord>('execution', executionId).result, undefined);
    assert.equal(sessions.store.all('notification_outbox').length, 0);
    assert.equal(transport.filter(message => message.kind === 'result.stored').length, 0);
    sessions.devices.durableSettlement = record => { assert.equal(sessions.store.db.isTransaction, true); settlementHook(record); };
    receive(connection, envelope);
    assert.equal(sessions.store.all('notification_outbox').length, 1);
    assert.equal(transport.filter(message => message.kind === 'result.stored').length, 1);
    await ports.runtime.services.outboxes.drain();
    await ports.runtime.services.progress.tick();
    await eventually(async () => (await ports!.runtime.harness.snapshot(RuntimeReceipts, durableConversationId(durableId), BACKGROUND_CONTEXT))?.receipts[`receipt:${executionId}:1`]?.state === 'written');
    assert.equal(faux.state.callCount, 2);
    const progress = await ports.runtime.host.executions.status(context, [executionId]);
    assert.ok(progress.ok); assert.equal(progress.value[executionId]!.stage, 'succeeded');
    assert.ok(sessions.store.replay(context.conversationId, 0).some(event => event.type === 'execution.progress'));
    faux.setResponses([fauxAssistantMessage(fauxToolCall('aimo_complete', { summary: 'Host read complete', deliverables: [] }, { id: 'complete' }), { stopReason: 'toolUse' }), fauxAssistantMessage('Delivered.')]);
    await conversations.submit(actor, context.conversationId, { ...intent, clientRequestId: 'complete', intent: 'Complete the task' });
    await eventually(async () => (await ports!.runtime.harness.snapshot(RuntimeStatus, durableConversationId(durableId), BACKGROUND_CONTEXT))?.state === 'delivered');
    assert.equal(effects, 1); assert.equal(discoveryCalls, 1);
    assert.equal(ports.runtime.services.ledger.links().length, 1);
    await conversations.read(actor, context.conversationId);
    assert.equal(sessions.store.get<string>('durable_active_run', context.conversationId) !== undefined, true);
    await eventually(async () => !await runtimeConversationBusy(ports!.runtime.harness, durableId));
    const providerCalls = faux.state.callCount;
    http = new CloudHttp(sessions, { publicUrl: 'http://127.0.0.1:3000', durable: ports });
    await http.listen(0);
    const address = http.server.address(); assert.ok(address && typeof address !== 'string');
    const base = `http://127.0.0.1:${address.port}/api/v1`;
    const post = (path: string, body: unknown) => fetch(base + path, { method: 'POST',
      headers: { Cookie: 'aimo_session=' + actor.sessionId, 'X-CSRF-Token': actor.csrfToken, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const refreshed = await post(`/conversations/${context.conversationId}/snapshot/refresh`, { reason: 'Explicit refresh' });
    assert.equal(refreshed.status, 200); const refreshedSnapshot = await refreshed.json();
    assert.equal((await ports.runtime.harness.snapshot(aimoDocuments['aimo.snapshot'], durableConversationId(durableId), BACKGROUND_CONTEXT))?.snapshotId, refreshedSnapshot.snapshotId);
    const reloaded = await post(`/conversations/${context.conversationId}/runs`, { ...intent, clientRequestId: 'reload', intent: '/reload Inspect again' });
    assert.equal(reloaded.status, 202); assert.equal((await reloaded.json()).phase, 'terminal');
    const cancelled = await post(`/executions/${executionId}/cancel`, { clientRequestId: 'cancel' });
    assert.equal(cancelled.status, 202); assert.equal((await cancelled.json()).cancelState, 'already_settled');
    assert.equal(discoveryCalls, 3); assert.equal(faux.state.callCount, providerCalls);
    assert.equal(effects, 1);
    const device = sessions.store.require<{ device: { connectionState: string } }>('device', 'device');
    device.device.connectionState = 'offline'; sessions.store.put('device', 'device', device);
    (sessions.devices as unknown as { connections: Map<string, unknown> }).connections.delete('device');
    const offline = await conversations.create(actor, project.projectId, { title: 'Offline admission', runtime: 'durable-1', selectedTarget: target });
    const offlineId = conversations.durableId(offline.conversationId);
    const offlineContext = { ...context, conversationId: offline.conversationId };
    const offlineSnapshot = await ports.runtime.host.snapshot.read(offlineContext);
    assert.ok(offlineSnapshot.ok); assert.deepEqual(offlineSnapshot.value.offlineDeviceIds, ['device']);
    faux.setResponses([
      fauxAssistantMessage(fauxToolCall('aimo_execute', { targetRef: ref, call: { kind: 'operation', name: 'read', version: '1' } }, { id: 'offline-execute' }), { stopReason: 'toolUse' }),
      transcript => { assert.match(JSON.stringify(transcript.messages), /device_offline/); return fauxAssistantMessage('The device is offline.'); },
      fauxAssistantMessage('Next input accepted.'),
    ]);
    await conversations.submit(actor, offline.conversationId, { ...intent, clientRequestId: 'offline', intent: 'Read the offline host.' });
    await eventually(async () => !await runtimeConversationBusy(ports!.runtime.harness, offlineId));
    assert.equal((await ports.runtime.harness.snapshot(RuntimeStatus, durableConversationId(offlineId), BACKGROUND_CONTEXT))?.state, 'idle');
    await conversations.submit(actor, offline.conversationId, { ...intent, clientRequestId: 'offline-next', intent: 'Continue with another task.' });
    await eventually(async () => !await runtimeConversationBusy(ports!.runtime.harness, offlineId));
    assert.equal(faux.state.callCount, providerCalls + 3); assert.equal(effects, 1);
    assert.ok(ports.cutover);
    const persistedRoles = await ports.runtime.harness.snapshot(RuntimeModelRoles, durableConversationId(durableId), BACKGROUND_CONTEXT);
    assert.equal(persistedRoles?.roles.parent?.role, 'parent');
    assert.equal(persistedRoles?.roles.compaction?.role, 'compaction');
    assert.match(persistedRoles?.roles.parent?.configRevision ?? '', /^sha256:[a-f0-9]{64}$/);
    const health = await fetch(base + '/health');
    assert.equal(health.status, 200, await health.clone().text());
    const healthBody = await health.json() as any;
    assert.equal(healthBody.models.parent.available, true);
    assert.equal(healthBody.models.compaction.available, true);
    assert.equal(healthBody.models.classifier.available, false);
    const cutoverLegacy = sessions.createConversation(actor, project.projectId, { title: 'Historical cutover entry' });
    conversations.metadata.insert(cutoverLegacy.conversationId, { runtime: 'legacy-0.85', frozen: false });
    const preview = await post(`/projects/${project.projectId}/runtime-cutover`, { dryRun: true });
    assert.equal(preview.status, 200);
    assert.ok((await preview.json()).conversationIds.includes(cutoverLegacy.conversationId));
    assert.equal(conversations.metadata.read(cutoverLegacy.conversationId).frozen, false);
    const cutover = await post(`/projects/${project.projectId}/runtime-cutover`, {});
    assert.equal(cutover.status, 200); assert.equal((await cutover.json()).status, 'complete');
    assert.equal(conversations.metadata.read(cutoverLegacy.conversationId).frozen, true);
    assert.equal(faux.state.callCount, providerCalls + 3);
    const rollback = await post(`/projects/${project.projectId}/runtime-rollback`, {});
    assert.equal(rollback.status, 200); assert.equal((await rollback.json()).defaultRuntime, 'durable-1');
    assert.deepEqual(errors, []);
  } finally { await http?.close(); await ports?.close(); await sessions.close(); await rm(directory, { recursive: true, force: true }); }
});
