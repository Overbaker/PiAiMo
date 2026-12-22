// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { WorkflowState } from '@aimo/host-api';
import { BACKGROUND_CONTEXT, fauxAssistantMessage, fauxToolCall } from '../../../packages/durable-host/test/pi-support.js';
import { WorkflowRuns } from '../src/design-workflows/runs.js';
import { targetIncarnation, targetReference } from '../src/host/target-refs.js';
import { actor, eventually } from './support/round2.js';
import { workflowFixture } from './support/workflow-fixture.js';

test('INT4 admission restart starts exactly one supervisor with the accepted frozen input; stop works', async t => {
  const f = await workflowFixture(t); f.hold();
  const module = await f.module('Accepted query');
  const frozen = await f.freeze('Admission recovery', { documentRoles: [f.role()], nodes: [{ instanceId: 'query', kind: 'module', title: 'Query', ports: [], moduleRef: { moduleId: module.module.moduleId, version: 1 }, parameters: { height: 7, width: 1 }, documentRoleId: 'model' }], relations: [], publicPorts: [] });
  let startInput: unknown, requestId: string | undefined;
  const interrupted = new WorkflowRuns(f.service, undefined, { ...f.durable.workflows,
    assertSelected: (...args) => f.durable.workflows.assertSelected(...args),
    start: async (input, request) => { startInput = structuredClone(input); requestId = request; throw new Error('crash_before_supervisor'); },
    stop: (...args) => f.durable.workflows.stop(...args), rebind: (...args) => f.durable.workflows.rebind(...args),
  });
  await assert.rejects(interrupted.submit(actor, frozen.input), /crash_before_supervisor/);
  const runId = f.service.store.all<any>('design_workflow_run')[0].view.runId;
  assert.equal(f.service.getRun(actor, runId).run.phase, 'accepted');
  const pending = f.service.store.require<any>('design_workflow_pending_start', runId);
  assert.deepEqual(pending.frozen, startInput); assert.equal(pending.requestId, requestId);
  // Later draft edits must not alter the accepted supervisor's input.
  f.workflows.update(actor, frozen.flow.workflow.workflowId, { expectedRevision: 1, title: 'Edited', documentRoles: [f.role()], nodes: [], relations: [], publicPorts: [] });
  await f.restart();
  await eventually(() => !!f.service.store.get('design_workflow_task_projection', runId), 'supervisor recovered');
  assert.equal(f.service.store.get('design_workflow_pending_start', runId), undefined);
  const projection = f.service.store.require<WorkflowState>('design_workflow_task_projection', runId);
  assert.deepEqual(projection.frozen, startInput);
  // Replay the outbox acknowledgement gap, plus the original API request.
  f.service.store.put('design_workflow_pending_start', runId, pending);
  await f.runtime.reconcilePendingStarts();
  assert.equal((await f.runtime.submit(actor, frozen.input)).runId, runId);
  const tasks = (await f.durable.runtime.storage.scanTasks({}, 100, undefined, BACKGROUND_CONTEXT)).items;
  assert.equal(tasks.filter(task => task.kind === 'aimo.workflow_supervisor').length, 1);
  assert.equal(tasks.filter(task => task.kind === 'aimo.workflow_node').length, 1);
  assert.equal(f.service.store.all('run').length, 1);
  await f.runtime.stop(actor, runId);
  await eventually(() => f.service.store.require<WorkflowState>('design_workflow_task_projection', runId).state === 'aborted', 'recovered supervisor stopped');
  assert.ok(f.submissions.length <= 1);
});

for (const mode of ['pending', 'restart', 'unknown-restart']) test('INT4 adaptive conversation ends before host receipt: ' + mode, async t => {
  const restart = mode !== 'pending';
  const f = await workflowFixture(t); f.hold();
  const targetRef = targetReference(f.target.deviceId, targetIncarnation(f.target));
  f.durable.faux.setResponses([
    fauxAssistantMessage(fauxToolCall('aimo_execute', { targetRef, call: { kind: 'operation', name: 'program_test', version: '1.0', parameters: { height: 4 } } }, { id: 'early-execute' }), { stopReason: 'toolUse' }),
    fauxAssistantMessage('Conversation done; execution is still pending.'),
  ]);
  const module = await f.module('Dependent');
  const frozen = await f.freeze('Early adaptive completion', { documentRoles: [f.role()], nodes: [
    { instanceId: 'adaptive', kind: 'action', title: 'Adaptive', ports: [], documentRoleId: 'model' },
    { instanceId: 'dependent', kind: 'module', title: 'Dependent', ports: [], moduleRef: { moduleId: module.module.moduleId, version: 1 }, documentRoleId: 'model' },
  ], relations: [{ relationId: 'then', kind: 'depends_on', source: { nodeId: 'adaptive' }, target: { nodeId: 'dependent' } }], publicPorts: [] });
  const accepted = await f.runtime.submit(actor, frozen.input);
  await eventually(() => f.submissions.length === 1, 'adaptive admitted');
  await eventually(() => Object.values(f.service.store.require<WorkflowState>('design_workflow_task_projection', accepted.runId).nodes).some(value => value.workerSupervisorId && value.state === 'reconciling' && value.executionIds?.length === 1), 'adaptive awaiting evidence');
  const projection = f.service.store.require<WorkflowState>('design_workflow_task_projection', accepted.runId);
  const node = Object.values(projection.nodes).find(value => value.workerSupervisorId)!;
  let task = await f.durable.runtime.harness.getTask(node.taskId as never, BACKGROUND_CONTEXT);
  for (let attempt = 0; (task!.state as any).checkpoint?.phase !== 'adaptive_reconcile' && attempt < 700; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    task = await f.durable.runtime.harness.getTask(node.taskId as never, BACKGROUND_CONTEXT);
  }
  assert.equal((task!.state as any).checkpoint.phase, 'adaptive_reconcile');
  assert.equal((task!.state as any).checkpoint.executions.length, 1);
  assert.deepEqual(node.executionIds, [f.submissions[0]!.executionId]);
  assert.equal(f.service.getRun(actor, accepted.runId).run.phase, 'running');
  if (mode === 'unknown-restart') {
    f.finish(f.submissions[0]!, result => { result.sourceEvidence = 'unresolved'; result.report = null; result.snapshot.outcome = 'unknown'; result.snapshot.resultCompleteness = 'pending'; result.snapshot.dispatchState = 'observed_running'; });
    await eventually(() => f.service.store.require<any>('execution', f.submissions[0]!.executionId).snapshot.outcome === 'unknown', 'unknown evidence recorded');
  }
  if (restart) await f.restart();
  f.release(); f.finish(f.submissions[0]!, result => { result.snapshot.revision = 5; });
  await eventually(() => Object.values(f.service.store.require<WorkflowState>('design_workflow_task_projection', accepted.runId).nodes).some(value => value.workerSupervisorId && value.state === 'completed'), 'late receipt completes adaptive node');
  if (restart) {
    const binding = await f.runtime.bindings.freeze(actor, frozen.snapshot.snapshotId, f.conversation.conversationId, f.service.getWorkingSet(actor, f.conversation.conversationId).revision, [], 'renewed');
    await f.runtime.rebind(actor, accepted.runId, binding.bindingId, 'renewed');
  }
  await f.settled(accepted.runId);
  assert.equal(f.service.getRun(actor, accepted.runId).run.outcome, 'succeeded');
  assert.equal(f.submissions.length, 2, 'one adaptive execution and one dependent execution');
  const tasks = (await f.durable.runtime.storage.scanTasks({}, 100, undefined, BACKGROUND_CONTEXT)).items;
  assert.equal(tasks.filter(task => task.kind === 'aimo.worker').length, 1, 'the conversation is never redispatched');
});

test('INT4 a failed adaptive conversation retains its admitted effects in the node projection', async t => {
  const f = await workflowFixture(t); f.hold();
  const targetRef = targetReference(f.target.deviceId, targetIncarnation(f.target));
  f.durable.faux.setResponses([
    fauxAssistantMessage(fauxToolCall('aimo_execute', { targetRef, call: { kind: 'operation', name: 'program_test', version: '1.0', parameters: { height: 4 } } }, { id: 'failed-worker-execute' }), { stopReason: 'toolUse' }),
    async () => { throw new Error('fixture_worker_failed'); },
  ]);
  const frozen = await f.freeze('Failed worker evidence', { documentRoles: [f.role()], nodes: [{ instanceId: 'adaptive', kind: 'action', title: 'Adaptive', ports: [], documentRoleId: 'model' }], relations: [], publicPorts: [] });
  const accepted = await f.runtime.submit(actor, frozen.input);
  await eventually(() => f.submissions.length === 1, 'failed worker admitted effect');
  await f.settled(accepted.runId);
  const state = f.service.store.require<WorkflowState>('design_workflow_task_projection', accepted.runId);
  const node = Object.values(state.nodes)[0]!;
  assert.equal(node.state, 'failed');
  assert.deepEqual(node.executionIds, [f.submissions[0]!.executionId]);
  assert.deepEqual(f.runtime.read(actor, accepted.runId).nodeExecutions[0]!.executionIds, [f.submissions[0]!.executionId]);
  f.finish(f.submissions[0]!);
});
