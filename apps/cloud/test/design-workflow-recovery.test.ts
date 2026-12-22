// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 4.5: restart, disconnect and unknown-effect recovery of an accepted workflow run.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ExecutionSubmit } from '@aimo/contracts';
import { readRecovery } from '../src/design-workflows/run-status.js';
import { actor, eventually } from './support/round2.js';
import { id } from '../src/store.js';
import { workflowFixture, type WorkflowFixture } from './support/workflow-fixture.js';

const height = (submit: ExecutionSubmit): number => submit.operationOrCode.kind === 'operation' ? submit.operationOrCode.parameters.height as number : NaN;

async function chain(f: WorkflowFixture) {
  const query = await f.module('Query');
  const node = (instanceId: string, value: number) => ({ instanceId, title: instanceId, kind: 'module' as const, moduleRef: { moduleId: query.module.moduleId, version: 1 }, ports: [], parameters: { height: value, width: 1 }, documentRoleId: 'model' });
  return f.freeze('Recovery chain', { documentRoles: [f.role()], nodes: [node('first', 1), node('second', 2), node('third', 3)], relations: [
    { relationId: 'a', kind: 'depends_on', source: { nodeId: 'first' }, target: { nodeId: 'second' } },
    { relationId: 'b', kind: 'depends_on', source: { nodeId: 'second' }, target: { nodeId: 'third' } },
  ], publicPorts: [] });
}

test('4.5 after a service restart a completed node is never executed again and the in-flight node is reconciled first', async t => {
  const f = await workflowFixture(t); f.hold();
  const frozen = await chain(f);
  const accepted = await f.runtime.submit(actor, frozen.input);
  await eventually(() => f.submissions.length === 1, 'first dispatched');
  f.finish(f.submissions[0]!);
  await eventually(() => f.submissions.length === 2, 'second dispatched');
  // The process stops while the second node's effect is unknown.
  await f.restart();
  let run = f.service.getRun(actor, accepted.runId).run;
  assert.equal(run.phase, 'running');
  let recovery = readRecovery(f.runtime, actor, accepted.runId);
  assert.deepEqual(recovery.nodes.map(node => node.state), ['succeeded', 'reconciliation_required', 'pending']);
  assert.deepEqual(recovery.nextActions, ['reconcile']);
  // Even with a binding current for the new connection, no replacement run is admitted over an unknown effect.
  const fresh = await f.runtime.bindings.freeze(actor, frozen.snapshot.snapshotId, f.conversation.conversationId, f.service.getWorkingSet(actor, f.conversation.conversationId).revision, [], 'after-restart');
  await assert.rejects(f.runtime.rerun(actor, { ...frozen.input, bindingId: fresh.bindingId, sourceWorkflowRunId: accepted.runId, clientRequestId: 'rerun-unknown', fromInstancePaths: [['second']] }), /Reconcile unknown effects/);
  assert.equal(f.service.store.all('run').length, 1);
  // The device reports the original outcome of the unknown execution; nothing is re-dispatched to learn it.
  f.finish(f.submissions[1]!, result => { result.snapshot.revision = 5; });
  await eventually(() => readRecovery(f.runtime, actor, accepted.runId).nodes[1]!.state === 'succeeded', 'unknown reconciled');
  recovery = readRecovery(f.runtime, actor, accepted.runId);
  assert.equal(recovery.unresolvedExecutionIds.length, 0);
  assert.ok(recovery.nextActions.includes('rebind'), 'pending work needs a binding current for the new connection');
  // A reopened (different lifetime) document cannot continue the accepted run.
  const working = f.service.getWorkingSet(actor, f.conversation.conversationId);
  const stale = { ...f.target, targetGeneration: 5 };
  f.targets[0] = stale;
  await f.service.devices.discover(f.target.deviceId, stale, true);
  f.service.updateWorkingSet(actor, f.conversation.conversationId, { expectedRevision: working.revision, routingMode: 'auto', entries: [{ entryId: 'document0', target: stale, role: 'read', label: 'Document 0', provenance: 'user' }] });
  const reopened = await f.runtime.bindings.freeze(actor, frozen.snapshot.snapshotId, f.conversation.conversationId, f.service.getWorkingSet(actor, f.conversation.conversationId).revision, [], 'reopened');
  await assert.rejects(f.runtime.rebind(actor, accepted.runId, reopened.bindingId, 'rebind-reopened'), /reopened or different document/);
  // The same document re-authorized after reconnect continues only the unfinished node.
  const same = { ...stale, targetGeneration: 4 };
  f.targets[0] = same;
  await f.service.devices.discover(f.target.deviceId, same, true);
  f.service.updateWorkingSet(actor, f.conversation.conversationId, { expectedRevision: f.service.getWorkingSet(actor, f.conversation.conversationId).revision, routingMode: 'auto', entries: [{ entryId: 'document0', target: same, role: 'read', label: 'Document 0', provenance: 'user' }] });
  const renewed = await f.runtime.bindings.freeze(actor, frozen.snapshot.snapshotId, f.conversation.conversationId, f.service.getWorkingSet(actor, f.conversation.conversationId).revision, [], 'renewed');
  const rebound = await f.runtime.rebind(actor, accepted.runId, renewed.bindingId, 'rebind');
  assert.equal(rebound.bindingSnapshotId, frozen.binding.bindingId, 'the accepted view keeps its original binding');
  assert.equal((await f.runtime.rebind(actor, accepted.runId, renewed.bindingId, 'rebind')).runId, accepted.runId, 'rebind replays idempotently');
  await assert.rejects(f.runtime.rebind(actor, accepted.runId, reopened.bindingId, 'rebind'), /already rebound another binding/);
  f.release();
  run = f.service.getRun(actor, accepted.runId).run;
  await f.settled(accepted.runId);
  run = f.service.getRun(actor, accepted.runId).run;
  assert.equal(run.outcome, 'succeeded', JSON.stringify(run.error));
  assert.deepEqual(f.submissions.map(height), [1, 2, 3], 'each node executed exactly once across the restart');
  assert.equal(f.modelCalls(), 0);
});

test('4.5 a device disconnect leaves settled work as history and a rerun freezes a new snapshot without touching the old DAG', async t => {
  const f = await workflowFixture(t); f.hold();
  const frozen = await chain(f);
  const accepted = await f.runtime.submit(actor, frozen.input);
  await eventually(() => f.submissions.length === 1, 'first dispatched');
  f.finish(f.submissions[0]!);
  await eventually(() => f.submissions.length === 2, 'second dispatched');
  f.finish(f.submissions[1]!, result => { result.snapshot.outcome = 'failed'; result.report!.success = false; result.report!.status = 'failed'; result.report!.code = 'Fixture'; });
  await f.settled(accepted.runId);
  f.disconnect();
  await eventually(() => f.service.devices.list(actor.principalId, f.project.projectId).every(device => device.connectionState !== 'online'), 'device offline');
  const recovery = readRecovery(f.runtime, actor, accepted.runId);
  assert.deepEqual(recovery.nodes.map(node => node.state), ['succeeded', 'failed', 'failed']);
  assert.deepEqual(recovery.nextActions, ['rerun']);
  const before = structuredClone(f.service.store.require('design_workflow_run', accepted.runId));
  await f.connect(); f.release();
  const binding = await f.runtime.bindings.freeze(actor, frozen.snapshot.snapshotId, f.conversation.conversationId, f.service.getWorkingSet(actor, f.conversation.conversationId).revision, [], 'after-reconnect');
  const rerun = await f.runtime.rerun(actor, { ...frozen.input, bindingId: binding.bindingId, sourceWorkflowRunId: accepted.runId, clientRequestId: 'retry-second', fromInstancePaths: [['second']] });
  await f.settled(rerun.runId);
  assert.equal(f.service.getRun(actor, rerun.runId).run.outcome, 'succeeded');
  assert.deepEqual(f.submissions.map(height), [1, 2, 2, 3], 'the succeeded first node is reused, not repeated');
  assert.deepEqual(f.service.store.require('design_workflow_run', accepted.runId), before, 'the old run and DAG are unchanged');
  assert.notEqual(rerun.runId, accepted.runId);
});
