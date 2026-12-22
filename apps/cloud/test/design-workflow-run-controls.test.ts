// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 4.3: adoption, cancel request/confirmation, usage visibility and harness scheduling constraints.
// Token ceilings were removed globally (aimo-harness-orchestration decisions 1/2): usage is recorded and shown only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertContract } from '@aimo/contracts';
import type { CanvasTaskArea, CanvasTaskAreaUpdate, DesignWorkflowRunControls, ExecutionSubmit } from '@aimo/contracts';
import { CanvasTaskAreas } from '../src/canvas/task-areas.js';
import { readControls, workflowAdoptionSource } from '../src/design-workflows/run-controls.js';
import { actor, eventually } from './support/round2.js';
import { id } from '../src/store.js';
import { numberPort, workflowFixture } from './support/workflow-fixture.js';

const height = (submit: ExecutionSubmit): number => submit.operationOrCode.kind === 'operation' ? submit.operationOrCode.parameters.height as number : NaN;
function changes(area: CanvasTaskArea): CanvasTaskAreaUpdate {
  const { areaId: _id, projectId: _project, boardId: _board, revision, boardRevision, createdAt: _created, updatedAt: _updated, ...fields } = area;
  return { ...fields, expectedRevision: revision, expectedBoardRevision: boardRevision };
}

/** Two independent writing branches and one dependent writer, all on the same document. */
async function branches(t: Parameters<typeof workflowFixture>[0]) {
  const f = await workflowFixture(t, { mutating: true, respond: submit => ({ area: height(submit) }) });
  const writer = await f.module('Writer', [numberPort('area', 'output', false)]);
  const node = (instanceId: string, value: number) => ({ instanceId, title: instanceId, kind: 'module' as const, moduleRef: { moduleId: writer.module.moduleId, version: 1 }, ports: [numberPort('area', 'output', false)], parameters: { height: value, width: 1 }, documentRoleId: 'model' });
  const frozen = await f.freeze('Branches', { documentRoles: [f.role()], nodes: [node('left', 1), node('right', 2), node('join', 3)], relations: [
    { relationId: 'l', kind: 'depends_on', source: { nodeId: 'left' }, target: { nodeId: 'join' } },
    { relationId: 'r', kind: 'depends_on', source: { nodeId: 'right' }, target: { nodeId: 'join' } },
  ], publicPorts: [] });
  return { ...f, frozen };
}

test('4.3 parallel-looking branches on one document write one at a time inside the run package', async t => {
  const f = await branches(t); f.hold();
  const accepted = await f.runtime.submit(actor, f.frozen.input);
  for (let step = 0; step < 3; step++) {
    await eventually(() => f.submissions.length === step + 1, 'next node dispatched');
    // No second write is dispatched while one is in flight, whatever the visual arrangement.
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(f.submissions.length, step + 1);
    const controls = readControls(f.runtime, actor, accepted.runId);
    assert.equal(controls.scheduling.order, 'durable_dag'); assert.equal(controls.scheduling.workPackageId, String(f.service.store.require<any>('design_workflow_task_projection', accepted.runId).supervisorId));
    assert.equal(controls.scheduling.delegation, 'none'); assert.deepEqual(controls.scheduling.workerExecutionIds, []);
    assert.notEqual(controls.scheduling.activeInstancePath, null);
    f.finish(f.submissions[step]!);
  }
  await f.settled(accepted.runId);
  assert.equal(f.service.getRun(actor, accepted.runId).run.outcome, 'succeeded');
  assert.equal(f.submissions.at(-1) && height(f.submissions.at(-1)!), 3, 'the dependent writer runs last');
  const controls = readControls(f.runtime, actor, accepted.runId);
  assert.equal(controls.scheduling.activeInstancePath, null);
  assert.deepEqual(controls.scheduling.writers.map(writer => writer.instancePaths.length), [3], 'all three writers are listed on the one document');
  assert.deepEqual(controls.nodes.map(node => node.effects), ['writes_host', 'writes_host', 'writes_host']);
  // Every dispatched write stayed on the node's frozen target (the outer contract checked each call).
  assert.ok(f.submissions.every(submit => JSON.stringify(submit.target) === JSON.stringify(f.target)));
});

test('4.3 another active workflow writing the same document is visible, and its write is never dispatched concurrently', async t => {
  const f = await branches(t); f.hold();
  const first = await f.runtime.submit(actor, f.frozen.input);
  await eventually(() => f.submissions.length === 1, 'first run dispatched');
  // A second task conversation with the same document in its working set runs the same workflow.
  const conversation = await f.http.durable.create(actor, f.project.projectId, { title: 'Second scope' });
  const scope = f.service.updateWorkingSet(actor, conversation.conversationId, { expectedRevision: 0, routingMode: 'auto', entries: [{ entryId: 'document0', target: f.target, role: 'edit', label: 'Document', provenance: 'user' }] });
  await f.durable.snapshotRefresh(f.http.durable.authorize(actor, conversation.conversationId), { reason: 'second scope' });
  const binding = await f.runtime.bindings.freeze(actor, f.frozen.snapshot.snapshotId, conversation.conversationId, scope.revision, [], 'second-bindings');
  const second = await f.runtime.submit(actor, { ...f.frozen.input, bindingId: binding.bindingId, clientRequestId: 'second' });
  assert.deepEqual(readControls(f.runtime, actor, first.runId).scheduling.writers[0]!.otherActiveRuns.map(run => run.workflowRunId), [second.runId]);
  // While the first write holds the device, the second run's write is refused before dispatch, and the run
  // reports that exact reason instead of a generic unverified completion.
  await f.settled(second.runId);
  const refused = f.service.getRun(actor, second.runId).run;
  assert.equal(refused.outcome, 'failed'); assert.equal(refused.error?.code, 'workflow_node_not_dispatched');
  assert.match(refused.error?.message ?? '', /connector_busy/);
  assert.equal(f.submissions.length, 1, 'no concurrent write reached the device');
  f.release(); f.finish(f.submissions[0]!);
  for (let step = 1; step < 3; step++) { await eventually(() => f.submissions.length > step, 'next node'); }
  await f.settled(first.runId);
  assert.equal(f.service.getRun(actor, first.runId).run.outcome, 'succeeded');
  assert.equal(f.submissions.every(submit => submit.runId === first.runId), true);
});

test('4.3 cancel request and cancel confirmation are separate facts; usage is shown without any limit', async t => {
  const f = await branches(t); f.hold();
  const accepted = await f.runtime.submit(actor, f.frozen.input);
  await eventually(() => f.submissions.length === 1, 'first node dispatched');
  assert.equal(readControls(f.runtime, actor, accepted.runId).cancel.state, 'none');
  await f.runtime.stop(actor, accepted.runId);
  await eventually(() => f.service.getRun(actor, accepted.runId).run.cancelSummary.modelStopped, 'adapter stopped');
  const pending = readControls(f.runtime, actor, accepted.runId);
  assert.ok(['requested', 'reconciliation_required'].includes(pending.cancel.state), pending.cancel.state);
  assert.equal(pending.cancel.requested, true);
  assert.ok(pending.cancel.executions.every(value => !value.terminalConfirmed), 'the host has not confirmed yet');
  f.finish(f.submissions[0]!, result => { result.snapshot.outcome = 'cancelled'; result.snapshot.cancelState = 'acknowledged'; result.snapshot.revision = 5; result.report!.success = false; result.report!.status = 'cancelled'; result.report!.code = 'Cancelled'; });
  await f.settled(accepted.runId);
  const confirmed = readControls(f.runtime, actor, accepted.runId);
  assert.equal(confirmed.cancel.state, 'confirmed');
  assert.deepEqual(confirmed.cancel.executions.map(value => [value.instancePath?.[0], value.terminalConfirmed]), [['left', true]]);
  assert.equal(f.submissions.length, 1, 'no node starts after cancellation');
  // The canonical DTO carries usage only: no budget, gate or pause fields exist.
  const headers = f.login();
  const response = await fetch(`${f.base}/api/v1/design-workflow-runs/${accepted.runId}/controls`, { headers });
  assert.equal(response.status, 200);
  const dto = assertContract<DesignWorkflowRunControls>('DesignWorkflowRunControls', await response.json());
  assert.equal(dto.workerUsage, null, 'workflow nodes never spend worker usage');
  assert.equal(JSON.stringify(dto).includes('budget'), false);
});

test('4.3 adoption accepts only verified workflow outputs and never writes a host or changes the source run', async t => {
  const f = await branches(t);
  const accepted = await f.runtime.submit(actor, f.frozen.input);
  await f.settled(accepted.runId);
  const before = structuredClone(f.service.store.require('design_workflow_run', accepted.runId));
  const output = f.service.store.all<any>('execution').find(value => value.submit.runId === accepted.runId && value.result?.report?.dataArtifactRef)!.result.report.dataArtifactRef;
  const source = workflowAdoptionSource(f.runtime, actor, output);
  assert.equal(source?.workflowRunId, accepted.runId); assert.ok(source?.instancePath.length);
  const areas = new CanvasTaskAreas(f.service, f.runtime);
  const area = areas.create(actor, f.project.projectId, { boardId: f.project.defaultBoardId, expectedBoardRevision: f.service.board(actor, f.project.defaultBoardId).revision, title: 'Options', clientRequestId: 'area' });
  const dispatched = f.submissions.length;
  const adopted = areas.update(actor, area.areaId, { ...changes(area), adoptedRefs: [output] });
  assert.deepEqual(adopted.adoptedRefs, [output]);
  assert.equal(f.submissions.length, dispatched, 'adoption dispatches nothing');
  assert.deepEqual(f.service.store.require('design_workflow_run', accepted.runId), before, 'adoption never rewrites the source run');
  assert.deepEqual(readControls(f.runtime, actor, accepted.runId).adoption.map(value => value.areaId), [area.areaId]);
  // Contradict the node's receipt: its output is no longer verified history and cannot become a basis.
  const execution = f.service.store.all<any>('execution').find(value => value.result?.report?.dataArtifactRef?.artifactId === output.artifactId)!;
  execution.result.snapshot.routerRunId = id(); f.service.store.put('execution', execution.submit.executionId, execution);
  assert.throws(() => workflowAdoptionSource(f.runtime, actor, output), /verified workflow evidence/);
  const other = areas.create(actor, f.project.projectId, { boardId: f.project.defaultBoardId, expectedBoardRevision: f.service.board(actor, f.project.defaultBoardId).revision, title: 'Other', clientRequestId: 'other-area' });
  assert.throws(() => areas.update(actor, other.areaId, { ...changes(other), adoptedRefs: [output] }), /verified workflow evidence/);
});
