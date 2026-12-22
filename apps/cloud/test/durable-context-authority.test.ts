// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { buildModels } from '@aimo/durable-host';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT, createModels, fauxProvider, fauxAssistantMessage, fauxToolCall } from '../../../packages/durable-host/test/pi-support.js';
import { durableConversationId, runtimeConversationBusy, RuntimeReceipts } from '@aimo/durable-host';
import { aimoDocuments } from '../../../packages/ext-aimo-core/src/documents.js';
import type { DiscoveryResult } from '@aimo/contracts';
import type { HostContext } from '@aimo/host-api';
import type { ExecutionRecord } from '../src/records.js';
import { AiMoSessionService } from '../src/sessions.js';
import { startCloudDurable } from '../src/durable/startup.js';
import { loadDurableExtension } from '../src/durable/extensions.js';
import { DurableConversations } from '../src/durable/conversations.js';
import { CachedHostTargets } from '../src/host/cached-targets.js';
import { value } from './snapshot-fixture.js';
import { getCurrentSystemPrompt } from '@earendil-works/pi-ai/utils/transcript';

/** The value of an environment result; apps/cloud reaches pi-durable only through @aimo/durable-host. */
const getOrThrow = <T>(result: { ok: true; value: T } | { ok: false; error: unknown }): T => { if (!result.ok) throw result.error; return result.value; };

async function fixture() {
  const directory = await mkdtemp(join(import.meta.dirname, '.context-authority-'));
  const settingsPath = join(directory, 'extensions.json');
  await writeFile(settingsPath, JSON.stringify({ installed: [{ package: '@aimo/ext-aimo-core', version: '0.1.0',
    manifest: { name: 'aimo-core', version: '0.1.0', order: 0 } }], defaultProfile: ['aimo-core'] }));
  const faux = fauxProvider({ models: [{ id: 'parent' }] });
  const models = createModels(); models.setProvider(faux.provider);
  const accounts = [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', google: { email: 'owner@test.invalid' } }];
  const legacy = { history: () => [], open: async () => { throw new Error('Legacy must not open.'); } };
  let sessions = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts,
    piFactory: legacy, experience: false });
  const target = { kind: 'host_selector' as const, deviceId: 'device', targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const,
    hostInstanceId: '00000000-0000-4000-8000-000000000001', documentId: '00000000-0000-4000-8000-000000000002', targetGeneration: 0 };
  const observation: DiscoveryResult = { targets: { deviceId: 'device', observedAt: null, completeness: 'complete',
    targets: [{ target, availability: 'Ready', displayName: 'Original document' }] },
    capabilities: { deviceId: 'device', catalogHash: 'sha256:' + '1'.repeat(64), observedAt: null, completeness: 'complete',
      routerStatus: 'Ready', hostStatus: 'Ready', codeLanes: [], supportsHostContinuation: false,
      operations: [{ name: 'read', version: '1', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', mutability: 'read_only',
        description: 'Read', fileParameterPointers: [], parameterSchema: { type: 'object', additionalProperties: false } }] } };
  let discoveries = 0;
  const connect = () => {
    sessions.store.put('device', 'device', { device: { deviceId: 'device', ownerPrincipalId: 'owner', displayName: 'Fixture', connectionState: 'online', connectorVersion: '1', observedAt: null } });
    sessions.devices.observed = () => structuredClone(observation);
    sessions.devices.discover = async () => { discoveries++; return structuredClone(observation); };
    sessions.devices.submit = record => { record.sent = true; sessions.store.put('execution', record.submit.executionId, record); };
  };
  const errors: unknown[] = [];
  const open = () => startCloudDurable({ sessions, dataDirectory: directory, settingsPath,
    models: buildModels({ providers: {}, models: { parent: { provider: faux.provider.id, id: 'parent', thinkingLevel: 'off' }, compaction: { provider: faux.provider.id, id: 'parent', thinkingLevel: 'off' } } }, { registry: models }),
    gateInputs: { coreVersion: '0.1.0', runtimePins: { pi: '1.1.0' }, fixtureSet: 'faux', configuration: 'test' },
    load: loadDurableExtension, onError: error => errors.push(error), fixture: { localRunner: true } });
  connect();
  let ports = await open();
  const login = () => sessions.auth.authenticate('aimo_session=' + sessions.auth.createSession('owner').sessionId, undefined);
  let actor = login();
  const project = sessions.createProject(actor, 'Context authority');
  let conversations = new DurableConversations(sessions, ports);
  const create = async () => {
    const conversation = await conversations.create(actor, project.projectId, { title: 'Observer', runtime: 'durable-1', selectedTarget: target });
    const context: HostContext = { tenant: project.projectId, projectId: project.projectId, conversationId: conversation.conversationId, principalId: 'owner' };
    return { context, id: durableConversationId(conversations.durableId(context.conversationId)) };
  };
  const submit = (context: HostContext, request: string) => conversations.submit(actor, context.conversationId, {
    clientRequestId: request, intent: 'Inspect committed context.', boardId: project.defaultBoardId, expectedBoardRevision: 0,
    inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  return { create, submit, faux, observation, errors, get sessions() { return sessions; }, get ports() { return ports; }, get discoveries() { return discoveries; },
    async restart() {
      await ports.close(); await sessions.close();
      sessions = new AiMoSessionService({ dataDirectory: directory, publicUrl: 'http://127.0.0.1:3000', accounts, piFactory: legacy, experience: false });
      connect(); ports = await open(); actor = login(); conversations = new DurableConversations(sessions, ports);
    },
    async close() { await ports.close(); await sessions.close(); await rm(directory, { recursive: true, force: true }); } };
}

async function eventually(check: () => Promise<boolean>) {
  for (let index = 0; index < 300; index++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.fail('Durable document did not converge.');
}

test('a crash before the Durable snapshot commit retains one snapshot for admission, pages and the next prompt after restart', async t => {
  const f = await fixture();
  try {
    const { context, id } = await f.create();
    const original = value(await f.ports.snapshot.read(context));
    f.observation.targets.targets[0]!.displayName = 'Uncommitted document';
    f.observation.targets.targets[0]!.target = { ...f.observation.targets.targets[0]!.target, targetGeneration: 7 };
    const harness = f.ports.runtime.harness;
    const commit = harness.commit.bind(harness);
    let injected = false;
    const crash = t.mock.method(harness, 'commit', (work, commitContext) => commit(tx => work(new Proxy(tx, { get(transaction, key) {
      if (key === 'doc') return (...args: Parameters<typeof tx.doc>) => {
        if (!injected && args[0].definition.kind === 'aimo.snapshot') { injected = true; throw new Error('Crash before Durable snapshot commit'); }
        return Reflect.apply(transaction.doc, transaction, args);
      };
      const member = Reflect.get(transaction, key); return typeof member === 'function' ? member.bind(transaction) : member;
    } })), commitContext));
    await f.ports.snapshotRefresh(context, { reason: 'Explicit refresh' }).catch(() => {});
    assert.ok(injected);
    crash.mock.restore();
    const discoveries = f.discoveries;
    await f.restart();
    const current = value(await f.ports.snapshot.read(context));
    assert.deepEqual(current, original, 'L0 must read the snapshot that survived the Durable commit');
    const admissionTarget = value(await new CachedHostTargets(f.ports.snapshot, f.sessions.devices).resolve(context, original.targets[0]!.targetRef, false));
    assert.equal(admissionTarget.generation, 0);
    assert.deepEqual(value(await f.ports.snapshot.pages(context, current.document.snapshotId)), original.pages);
    assert.equal((await f.ports.runtime.harness.snapshot(aimoDocuments['aimo.snapshot'], id, BACKGROUND_CONTEXT))?.contentHash, current.document.contentHash);
    let checked = false;
    f.faux.setResponses([transcript => {
      const system = getCurrentSystemPrompt(transcript.messages);
      assert.match(system, new RegExp(current.document.contentHash));
      assert.match(system, /Original document/);
      assert.doesNotMatch(system, /Uncommitted document/);
      checked = true;
      return fauxAssistantMessage('Committed snapshot checked.');
    }]);
    await f.submit(context, 'after-crash');
    await eventually(async () => !await runtimeConversationBusy(f.ports.runtime.harness, String(id)));
    assert.equal(f.faux.state.callCount, 1);
    assert.ok(checked, 'The provider must validate the rendered prompt successfully');
    assert.equal(f.discoveries, discoveries, 'Restart and execution preparation must not discover');
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('a crash after the snapshot commit recovers the refreshed Durable snapshot for admission and prompt without discovery', async t => {
  const f = await fixture();
  try {
    const { context, id } = await f.create();
    const original = value(await f.ports.snapshot.read(context));
    f.observation.targets.targets[0]!.displayName = 'Refreshed document';
    f.observation.targets.targets[0]!.target = { ...f.observation.targets.targets[0]!.target, targetGeneration: 7 };
    const crash = t.mock.method(f.ports.snapshot, 'contextData', async () => { throw new Error('Crash after snapshot commit'); });
    await assert.rejects(f.ports.snapshotRefresh(context, { reason: 'Explicit refresh' }), /Crash after snapshot commit/);
    crash.mock.restore();
    const discoveries = f.discoveries;
    await f.restart();
    const current = value(await f.ports.snapshot.read(context));
    assert.notEqual(current.document.snapshotId, original.document.snapshotId);
    assert.equal((await f.ports.runtime.harness.snapshot(aimoDocuments['aimo.snapshot'], id, BACKGROUND_CONTEXT))?.snapshotId, current.document.snapshotId);
    assert.equal(value(await new CachedHostTargets(f.ports.snapshot, f.sessions.devices).resolve(context, current.targets[0]!.targetRef, false)).generation, 7);
    const environment = value(await f.ports.runtime.host.environment(context));
    const page = current.pages.find(page => page.path.endsWith('/inventory.json'))!;
    assert.equal(getOrThrow(await environment.readTextFile(page.path, BACKGROUND_CONTEXT)), page.content);
    let checked = false;
    f.faux.setResponses([transcript => {
      const system = getCurrentSystemPrompt(transcript.messages);
      assert.match(system, new RegExp(current.document.contentHash));
      assert.match(system, /Refreshed document/);
      checked = true;
      return fauxAssistantMessage('Refreshed snapshot checked.');
    }]);
    await f.submit(context, 'after-commit-crash');
    await eventually(async () => !await runtimeConversationBusy(f.ports.runtime.harness, String(id)));
    assert.equal(f.faux.state.callCount, 1);
    assert.ok(checked, 'The provider must validate the refreshed prompt successfully');
    assert.equal(f.discoveries, discoveries);
    assert.equal(f.sessions.store.all('aimo.snapshot').length, 0);
    assert.equal(f.sessions.store.all('host_snapshot_blob').length, 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});

test('initialization and ledger changes update every Durable observer of a shared target without refreshing snapshots', async () => {
  const f = await fixture();
  try {
    const owner = await f.create();
    const observer = await f.create();
    const snapshot = value(await f.ports.snapshot.read(owner.context));
    const observerSnapshot = value(await f.ports.snapshot.read(observer.context));
    const targetRef = snapshot.targets[0]!.targetRef;
    f.faux.setResponses([
      fauxAssistantMessage(fauxToolCall('aimo_execute', { targetRef, call: { kind: 'operation', name: 'read', version: '1', parameters: {} } }), { stopReason: 'toolUse' }),
      fauxAssistantMessage('Execution admitted.'),
    ]);
    await f.submit(owner.context, 'admit');
    await eventually(async () => !await runtimeConversationBusy(f.ports.runtime.harness, String(owner.id)));
    const record = f.sessions.store.all<ExecutionRecord>('execution')[0]!;
    const executionId = record.submit.executionId;
    const read = (id: typeof owner.id) => f.ports.runtime.harness.snapshot(aimoDocuments['aimo.unresolved'], id, BACKGROUND_CONTEXT);
    await eventually(async () => (await read(owner.id))?.executions.length === 1 && (await read(observer.id))?.executions.length === 1);
    const initialized = await f.create();
    assert.deepEqual((await read(initialized.id))?.executions.map(execution => execution.executionId), [executionId], 'Admission must preload unresolved executions from other conversations');
    let unresolvedChecked = false;
    f.faux.setResponses([transcript => {
      assert.match(getCurrentSystemPrompt(transcript.messages), new RegExp(executionId));
      unresolvedChecked = true;
      return fauxAssistantMessage('Unresolved execution is visible.');
    }]);
    await f.submit(observer.context, 'before-settlement');
    await eventually(async () => !await runtimeConversationBusy(f.ports.runtime.harness, String(observer.id)));
    assert.ok(unresolvedChecked, 'The observing prompt must include the other conversation execution');
    await f.ports.runtime.stop(owner.context);
    await f.ports.runtime.harness.commit(async tx => {
      for (const { id } of [owner, observer, initialized]) (await tx.doc(aimoDocuments['aimo.unresolved'], id)).executions = [];
    }, BACKGROUND_CONTEXT);
    const beforeRestart = f.discoveries;
    await f.restart();
    for (const { id } of [owner, observer, initialized]) assert.deepEqual((await read(id))?.executions.map(execution => execution.executionId), [executionId]);
    assert.equal(f.discoveries, beforeRestart, 'Startup rebuilds unresolved documents without host discovery');
    const before = f.discoveries;
    record.snapshot = { ...record.snapshot, revision: 1, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete' };
    record.result = { snapshot: record.snapshot, sourceEvidence: 'router_response', report: { success: true, status: 'succeeded', code: '', summary: 'Read complete',
      compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [] } };
    f.sessions.store.transaction(() => f.ports.runtime.recordGatewaySettlement(record));
    await f.ports.runtime.services.outboxes.drain();
    await eventually(async () => (await read(owner.id))?.executions.length === 0 && (await read(observer.id))?.executions.length === 0 && (await read(initialized.id))?.executions.length === 0);
    assert.equal((await f.ports.runtime.harness.snapshot(RuntimeReceipts, owner.id, BACKGROUND_CONTEXT))?.receipts[`receipt:${executionId}:1`]?.state, 'written');
    let settlementChecked = false;
    f.faux.setResponses([transcript => {
      assert.doesNotMatch(getCurrentSystemPrompt(transcript.messages), new RegExp(executionId));
      settlementChecked = true;
      return fauxAssistantMessage('Settlement is visible.');
    }]);
    await f.submit(observer.context, 'after-settlement');
    await eventually(async () => !await runtimeConversationBusy(f.ports.runtime.harness, String(observer.id)));
    assert.ok(settlementChecked, 'The observing prompt must remove the settled execution');
    assert.deepEqual(value(await f.ports.snapshot.read(owner.context)), snapshot);
    assert.deepEqual(value(await f.ports.snapshot.read(observer.context)), observerSnapshot);
    assert.equal(f.discoveries, before);
    assert.equal(f.sessions.store.all('aimo.unresolved').length, 0);
    assert.deepEqual(f.errors, []);
  } finally { await f.close(); }
});
