// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ConversationWorkingSet, WorkingSetEntry, WorkingSetUpdate } from '@aimo/contracts';
import { DurableRuns } from '../src/durable/runs.js';
import type { ExecutionRecord, RunRecord } from '../src/records.js';
import { requireWorkingTarget, targetIdentity } from '../src/working-set.js';
import { fixture } from './durable-conversations-fixture.js';
import { resolved } from './host-l0-fixture.js';
import { HostAdmissionService } from '../src/host/admission-service.js';
import { SessionHostAuthority } from '../src/host/authorization.js';
import { SessionScopeService } from '../src/host/scope-service.js';
import { sharedConversationGate } from '../src/host/commit-after-await.js';
import { ExecutionIdentityLedger } from '../src/host/execution-identity.js';
import { createLedgerExecution } from '../src/host/ledger-execution.js';
import { DurableExecutionLinks, type TrackerInput } from '../src/host/durable-links.js';
import { ExecutionLinkReconciler } from '../src/host/link-reconciler.js';
import { success } from '../src/host/conversation-gate.js';
import { targetReference } from '../src/host/target-refs.js';
import { BACKGROUND_CONTEXT, createSession, defineTask, MemoryStorage } from '../../../packages/durable-host/test/pi-support.js';

async function scopeFixture() {
  const f = await fixture();
  const conversation = await f.http.durable.create(f.actor, f.project.projectId, { title: 'Editable scope' });
  // Only discovery is simulated: membership, device ownership and target validation use real services.
  f.service.store.put('device', 'device', { device: { deviceId: 'device', ownerPrincipalId: 'owner', connectionState: 'online' } });
  f.service.devices.observed = () => ({ targets: { deviceId: 'device', completeness: 'complete', observedAt: new Date().toISOString(), targets: [{ target: resolved.target, availability: 'Ready', displayName: 'B.3dm' }] }, capabilities: resolved.catalog });
  const entry: WorkingSetEntry = { entryId: 'document', target: resolved.target, label: 'B.3dm', role: 'read', provenance: 'user' };
  const path = `/conversations/${conversation.conversationId}/working-set`;
  const read = async () => {
    const response = await f.request(path); assert.equal(response.status, 200);
    return await response.json() as ConversationWorkingSet;
  };
  const update = (body: WorkingSetUpdate) => f.request(path, 'PUT', body);
  return { ...f, conversation, entry, path, read, update };
}

test('Durable scope saves reference/read/edit/output roles and shares persisted revision history with host authorization', async () => {
  const f = await scopeFixture();
  try {
    f.service.updateWorkingSet = () => { throw new Error('Legacy update and waiter resumption must not run'); };
    let scope = await f.read();
    for (const role of ['reference', 'read', 'edit', 'output'] as const) {
      const response = await f.update({ expectedRevision: scope.revision, routingMode: 'auto', deliveryMode: 'rhino_geometry', entries: [{ ...f.entry, role }] });
      assert.equal(response.status, 200, await response.clone().text());
      const next = await response.json() as ConversationWorkingSet;
      assert.equal(next.revision, scope.revision + 1); assert.equal(next.entries[0]!.role, role);
      assert.equal(next.entries[0]!.provenance, 'explicit');
      assert.equal(targetIdentity(next.entries[0]!.target!), targetIdentity(f.entry.target!));
      assert.deepEqual(await f.read(), next);
      assert.deepEqual(f.service.store.get('working_set_history', f.conversation.conversationId + ':' + next.revision), next);
      const write = () => requireWorkingTarget(next, resolved.target, { kind: 'operation', name: 'write', version: '1', parameters: {} }, resolved.catalog);
      if (role === 'edit' || role === 'output') assert.doesNotThrow(write); else assert.throws(write);
      const read = () => requireWorkingTarget(next, resolved.target, { kind: 'operation', name: 'read', version: '1', parameters: {} }, resolved.catalog);
      if (role === 'reference') assert.throws(read); else assert.doesNotThrow(read);
      scope = next;
    }
    assert.equal((await f.update({ expectedRevision: scope.revision, routingMode: 'auto', entries: [] })).status, 200);
    assert.deepEqual((await f.read()).entries, []);
  } finally { await f.close(); }
});

test('Durable scope rejects stale concurrent writes with 409 and duplicates with working_set_duplicate', async () => {
  const f = await scopeFixture();
  try {
    const change: WorkingSetUpdate = { expectedRevision: 0, routingMode: 'auto', entries: [f.entry] };
    const responses = await Promise.all([f.update(change), f.update(change)]);
    assert.deepEqual(responses.map(value => value.status).sort(), [200, 409]);
    assert.equal((await responses.find(value => value.status === 409)!.json()).code, 'working_set_stale');
    const before = await f.read();
    for (const entries of [[f.entry, { ...f.entry, entryId: 'another' }], [f.entry, { entryId: f.entry.entryId, target: { kind: 'router_local' as const, deviceId: 'device' }, role: 'read' as const, label: 'Router' }]]) {
      const duplicate = await f.update({ ...change, expectedRevision: before.revision, entries });
      assert.equal(duplicate.status, 400); assert.equal((await duplicate.json()).code, 'working_set_duplicate');
      assert.deepEqual(await f.read(), before);
    }
  } finally { await f.close(); }
});

for (const change of ['freeze', 'revoke'] as const) test(`Durable scope rechecks ${change} after waiting for the shared admission gate`, async () => {
  const f = await scopeFixture();
  let release!: () => void;
  try {
    const before = await f.read();
    const context = f.http.durable.authorize(f.actor, f.conversation.conversationId);
    const gate = sharedConversationGate(f.service.store);
    const waiting = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const reached = new Promise<void>(resolve => { entered = resolve; });
    const holder = gate.run(context, async () => { entered(); await waiting; });
    await reached;
    const run = gate.run.bind(gate);
    let queued!: () => void;
    const enqueued = new Promise<void>(resolve => { queued = resolve; });
    gate.run = (context, work) => { queued(); return run(context, work); };
    const pending = f.update({ expectedRevision: 0, routingMode: 'auto', entries: [f.entry] });
    await enqueued;
    if (change === 'freeze') f.http.durable.metadata.freeze(f.conversation.conversationId);
    else f.service.auth.logout(f.actor);
    release(); await holder;
    const response = await pending;
    assert.equal(response.status, change === 'freeze' ? 409 : 401);
    assert.equal((await response.json()).code, change === 'freeze' ? 'conversation_frozen' : 'session_expired');
    assert.deepEqual(f.service.store.get('working_set', f.conversation.conversationId), before);
    assert.equal(f.service.store.get('working_set_history', f.conversation.conversationId + ':1'), undefined);
  } finally { release?.(); await f.close(); }
});

test('Durable scope keeps unchanged offline entries, refuses new grants to offline or foreign devices and cross-project artifacts', async () => {
  const f = await scopeFixture();
  try {
    assert.equal((await f.update({ expectedRevision: 0, routingMode: 'auto', entries: [f.entry] })).status, 200);
    const scope = await f.read();
    f.service.store.put('device', 'device', { device: { deviceId: 'device', ownerPrincipalId: 'owner', connectionState: 'offline' } });
    assert.equal((await f.update({ expectedRevision: 1, routingMode: 'auto', entries: scope.entries })).status, 200);
    const offline = await f.update({ expectedRevision: 2, routingMode: 'auto', entries: [{ ...f.entry, role: 'edit' }] });
    assert.equal(offline.status, 409); assert.equal((await offline.json()).code, 'target_not_observed');
    const foreignDevice = { ...resolved.target, deviceId: 'foreign-device' };
    f.service.store.put('device', 'foreign-device', { device: { deviceId: 'foreign-device', ownerPrincipalId: 'foreign', connectionState: 'online' } });
    assert.equal((await f.update({ expectedRevision: 2, routingMode: 'auto', entries: [{ ...f.entry, target: foreignDevice }] })).status, 403);
    const other = f.service.createProject(f.actor, 'Other');
    const artifactRef = f.service.artifacts.createManaged(other.projectId, undefined, 'other.json', '{}', 'json', 'application/json', [], 'owner');
    const artifact = await f.update({ expectedRevision: 2, routingMode: 'auto', entries: [{ entryId: 'artifact', role: 'reference', artifactRef, label: 'Other' }] });
    assert.equal(artifact.status, 403); assert.equal((await artifact.json()).code, 'artifact_forbidden');
    assert.equal((await f.request(f.path, 'PUT', { expectedRevision: 2, routingMode: 'auto', entries: [] }, f.foreign)).status, 403);
    assert.equal((await f.read()).revision, 2);
  } finally { await f.close(); }
});

test('manual Durable scope edits leave running tasks and admitted executions frozen while later host calls use the new scope', async () => {
  const f = await scopeFixture();
  const session = createSession(new MemoryStorage());
  try {
    const context = f.http.durable.authorize(f.actor, f.conversation.conversationId);
    const gate = sharedConversationGate(f.service.store);
    const authority = new SessionHostAuthority(f.service.services, f.service.auth, () => f.actor, projectId => projectId);
    const scope = new SessionScopeService(f.service.services, f.service.store, authority, gate, () => f.actor, async () => success(resolved.target), () => 'ask', () => false, () => false);
    const ledger = new ExecutionIdentityLedger(f.service.store, 'scope-test');
    const durable = await session.commit(tx => tx.createConversation({ ownership: { kind: 'ownerless' } }), BACKGROUND_CONTEXT);
    const tracker = defineTask<TrackerInput, { phase: 'await' }, void>({ name: 'aimo.host-execution', version: 1, initial: () => ({ phase: 'await' }), phases: { await: async () => {} }, abort: async () => {} });
    const bridge = new DurableExecutionLinks(session, tracker, () => 'target', () => durable.id, () => BACKGROUND_CONTEXT);
    const links = new ExecutionLinkReconciler(ledger, bridge, error => { throw error; });
    await links.reconcile();
    const runs = new DurableRuns(f.service, { harness: { snapshot: async () => ({}) }, host: { snapshot: {} }, receipts: { submit: async () => {} } } as never);
    f.ports.runtimeStart.start = (context, id, input) => runs.start(context, id, input);
    const board = f.service.createBoard(f.actor, f.project.projectId, 'Board');
    assert.equal((await f.update({ expectedRevision: 0, routingMode: 'auto', entries: [{ ...f.entry, role: 'edit' }] })).status, 200);
    const started = await f.request(`/conversations/${f.conversation.conversationId}/runs`, 'POST', { clientRequestId: 'start', intent: 'Modify B', boardId: board.boardId, expectedBoardRevision: 0, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
    assert.equal(started.status, 202); const runId = (await started.json()).runId;
    const admission = new HostAdmissionService(authority, gate, ledger, links, {
      target: async () => success(resolved), scope: context => scope.read(context), scopeCurrent: context => scope.readCurrent(context),
      discovery: target => f.service.devices.observed(target.deviceId), workingSet: context => f.service.getWorkingSet(f.actor, context.conversationId),
      commitIntent: (context, intent) => bridge.commitIntent(context, intent), code: async () => '', receipt: async () => undefined,
      createExecution: (context, intent, target, source) => createLedgerExecution(f.service.store, f.service.artifacts, runId, context, intent, target, source),
    });
    const targetRef = targetReference('device', resolved.incarnation);
    const prepared = await admission.prepare(context, { taskId: 'task', callId: 'write' }, { targetRef, call: { kind: 'operation', name: 'write', version: '1' } });
    assert.ok(prepared.ok, JSON.stringify(prepared)); const accepted = await admission.admit(context, prepared.value); assert.ok(accepted.ok, JSON.stringify(accepted));
    const executionId = accepted.value.executionId;
    const execution = f.service.store.require<ExecutionRecord>('execution', executionId);
    execution.sent = true; execution.snapshot.dispatchState = 'dispatched';
    f.service.store.put('execution', executionId, execution);
    const run = f.service.store.require<RunRecord>('run', runId), binding = f.service.store.get('host_execution_target', executionId), identity = ledger.byExecutionId(executionId);
    assert.equal((await f.update({ expectedRevision: 1, routingMode: 'auto', entries: [] })).status, 200);
    assert.deepEqual(f.service.store.require<RunRecord>('run', runId), run);
    assert.deepEqual(f.service.store.require<ExecutionRecord>('execution', executionId), execution);
    assert.deepEqual(f.service.store.get('host_execution_target', executionId), binding);
    assert.deepEqual(ledger.byExecutionId(executionId), identity);
    assert.equal((await scope.read(context)).ok, true);
    const later = await admission.prepare(context, { taskId: 'task', callId: 'later' }, { targetRef, call: { kind: 'operation', name: 'write', version: '1' } });
    assert.equal(later.ok, false); if (!later.ok) assert.equal(later.error.code, 'scope_forbidden');
    assert.equal(f.service.store.all('execution').length, 1);
  } finally { await session.close(BACKGROUND_CONTEXT); await f.close(); }
});
