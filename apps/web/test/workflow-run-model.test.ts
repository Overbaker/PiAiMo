// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import type { CanvasTaskArea, DesignWorkflowRunControls, Run } from '@aimo/contracts/web';
import { availabilityReasonText, deriveWorkflowRunView, layerNodeState, pathKey, rerunGate, runConstraints, selectionBlockers, staleReasonText, supersededOutputs, workflowRefusalText, type WorkflowRunFacts } from '../src/design-canvas/workflow-run-model.js';
import { availability, evidence, node, projection, wfRun } from './workflow-run-fixtures.js';

const run = (runId: string, phase: Run['phase'] = 'terminal'): Run => ({ runId, phase, revision: 3 } as unknown as Run);
const area = (runRefs: string[], adoptedRefs: Array<{ artifactId: string; version: number }> = []): CanvasTaskArea => ({ areaId: 'area', runRefs, adoptedRefs, placements: [] } as unknown as CanvasTaskArea);

/** Run 1 produced a/b/c; run 2 reran b (and c downstream): b verified with a new output, c still pending. */
function family(): Record<string, WorkflowRunFacts> {
  return {
    r1: { run: wfRun('r1', '2026-09-24T01:00:00Z'), availability: availability('r1'), projection: projection('r1', [node('a', { artifacts: [evidence('out-a', 'r1')] }), node('b', { artifacts: [evidence('out-b1', 'r1')] }), node('c', { artifacts: [evidence('out-c1', 'r1')] })]) },
    r2: { run: wfRun('r2', '2026-09-24T02:00:00Z'), availability: availability('r2'), projection: projection('r2', [
      node('a', { artifacts: [evidence('out-a', 'r1')] }),
      node('b', { affected: true, reasons: ['accepted_rerun'], artifacts: [evidence('out-b2', 'r2')], reuse: 'not_applicable' }),
      node('c', { affected: true, stale: true, reasons: ['accepted_rerun'], evidenceState: 'unverified', reuse: 'not_applicable' }),
    ], { sourceWorkflowRunId: 'r1' }) },
  };
}

test('every availability reason the service emits has a Chinese label', () => {
  for (const code of ['binding_not_current', 'source_host_offline', 'source_read_deferred', 'source_device_offline', 'source_unverified', 'source_changed', 'source_unavailable', 'input_unavailable', 'input_unauthorized', 'history_unverified', 'execution_target_mismatch', 'executor_unavailable', 'executor_not_registered', 'required_plugin_unavailable', 'runtime_version_mismatch', 'environment_observation_stale', 'code_lane_unavailable', 'effects_not_verified', 'operation_version_unavailable', 'operation_parameters_incompatible', 'gh_public_interface_mismatch']) {
    const text = availabilityReasonText(code);
    assert.ok(/[一-鿿]/.test(text) && !text.includes(code), `${code} → ${text}`);
  }
  assert.match(availabilityReasonText('future_code'), /未识别的限制（future_code）/);
  for (const [code, text] of Object.entries(staleReasonText)) assert.ok(/[一-鿿]/.test(text), code);
  assert.match(workflowRefusalText('workflow_rerun_reconciliation_required'), /核销/);
  assert.match(workflowRefusalText('other', 'x'), /服务拒绝（other）：x/);
});

test('rerun limits: run-level reasons block and are labelled; history stays viewable', () => {
  const facts: WorkflowRunFacts = { run: wfRun('r1', '2026-09-24T01:00:00Z'), availability: availability('r1', {}, ['binding_not_current', 'source_host_offline']) };
  const gate = rerunGate(facts, run('r1'));
  assert.equal(gate.allowed, false);
  assert.deepEqual(gate.limits, [availabilityReasonText('binding_not_current'), availabilityReasonText('source_host_offline')]);
  const view = deriveWorkflowRunView({ r1: facts }, 'r1', { runs: [run('r1')] })!;
  assert.equal(view.historyViewable, true);
  assert.ok(view.nodes.every(value => !value.runnable && value.viewable));
  // A node-only reason limits that step, not the whole run.
  const partial: WorkflowRunFacts = { ...facts, availability: availability('r1', { c: ['source_read_deferred'] }) };
  assert.equal(rerunGate(partial, run('r1')).allowed, true);
  const partialView = deriveWorkflowRunView({ r1: partial }, 'r1')!;
  assert.deepEqual(selectionBlockers(partialView, [pathKey(['a'])]), []);
  // The service's preview adds c downstream; a non-runnable affected step blocks the submission.
  assert.equal(selectionBlockers(partialView, [pathKey(['a'])], projection('r1', [node('a', { affected: true }), node('c', { affected: true })], { mode: 'preview' })).length, 1);
  assert.match(rerunGate(facts, run('r1', 'running')).limits.join(), /运行尚未结束/);
  assert.match(rerunGate({ ...facts, run: wfRun('r1', 'x', { bindingSnapshotId: undefined }) }, run('r1')).limits.join(), /没有冻结的文档绑定/);
  assert.match(rerunGate({ run: facts.run }, run('r1')).limits.join(), /尚未读取/);
});

test('stale steps, variants and adoption come from the family projections', () => {
  const facts = family();
  const latest = deriveWorkflowRunView(facts, 'r2', { area: area(['r1', 'r2'], [{ artifactId: 'out-b2', version: 1 }]) })!;
  assert.equal(latest.ordinal, 2); assert.equal(latest.sourceOrdinal, 1);
  assert.equal(latest.staleCount, 1);
  assert.deepEqual(latest.nodes.find(value => value.key === pathKey(['c']))!.staleReasons, [staleReasonText.accepted_rerun]);
  const b = latest.nodes.find(value => value.key === pathKey(['b']))!;
  assert.deepEqual(b.variants.map(value => [value.artifactRef.artifactId, value.ordinal, value.adopted]), [['out-b1', 1, false], ['out-b2', 2, true]]);
  // A reused step's inherited output is one variant, attributed to the run that produced it.
  assert.deepEqual(latest.nodes.find(value => value.key === pathKey(['a']))!.variants.map(value => [value.artifactRef.artifactId, value.ordinal]), [['out-a', 1]]);
  // An unverified step offers nothing to adopt.
  assert.deepEqual(latest.nodes.find(value => value.key === pathKey(['c']))!.variants.map(value => value.artifactRef.artifactId), ['out-c1']);
  const first = deriveWorkflowRunView(facts, 'r1', { runs: [run('r1')], area: area(['r1', 'r2']) })!;
  assert.deepEqual(first.successor, { runId: 'r2', ordinal: 2 });
  assert.equal(first.rerun.allowed, false, 'a run already rerun is not a second source');
  assert.deepEqual(first.nodes.find(value => value.key === pathKey(['c']))!.supersededBy, { runId: 'r2', ordinal: 2, pending: true });
  assert.equal(first.nodes.find(value => value.key === pathKey(['a']))!.supersededBy, undefined);
});

test('downstream stale propagates to superseded outputs and clears from the same source', () => {
  const facts = family();
  const stale = supersededOutputs(facts, ['r1', 'r2']);
  assert.deepEqual([...stale.keys()].sort(), ['out-b1@1', 'out-c1@1']);
  assert.deepEqual(stale.get('out-c1@1'), { runId: 'r2', sourceRunId: 'r1', instancePath: ['c'], pending: true, ordinal: 2 });
  assert.equal(stale.get('out-b1@1')!.pending, false);
  assert.equal(supersededOutputs(facts, ['r1']).size, 0, 'runs outside the area never mark its cards');
  // The service verifies c in run 2: the same projection read clears the pending state.
  facts.r2!.projection!.nodes[2] = node('c', { affected: true, reasons: ['accepted_rerun'], artifacts: [evidence('out-c2', 'r2')], reuse: 'not_applicable' });
  assert.equal(supersededOutputs(facts, ['r1', 'r2']).get('out-c1@1')!.pending, false);
  assert.equal(deriveWorkflowRunView(facts, 'r2')!.staleCount, 0);
});

test('layer marks aggregate a subworkflow instance and read the exact step otherwise', () => {
  const facts: Record<string, WorkflowRunFacts> = { r1: { run: wfRun('r1', 'x'), projection: projection('r1', [node('a'), node('s', { instancePath: ['s', 'x'], stale: true, reasons: ['upstream_changed'] }), node('s', { instancePath: ['s', 'y'] })]) } };
  const view = deriveWorkflowRunView(facts, 'r1')!;
  assert.deepEqual(layerNodeState(view, ['s']), { stale: 1, limited: 2, total: 2, reasons: [staleReasonText.upstream_changed] });
  assert.deepEqual(layerNodeState(view, ['a']), { stale: 0, limited: 1, total: 1, reasons: [] });
  assert.equal(layerNodeState(view, ['sx']), undefined, 'a sibling id prefix is not a descendant');
  assert.equal(layerNodeState(undefined, ['a']), undefined);
});

test('constraints show sequential order, same-document writers and cancel state', () => {
  const controls = {
    workflowRunId: 'r1', runPhase: 'running', runOutcome: null,
    scheduling: { order: 'sequential', workPackageId: 'wp', activeInstancePath: ['b'], delegation: 'none', workerExecutionIds: [], writers: [{ target: { kind: 'host_selector', deviceId: 'd', hostInstanceId: 'h', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: 'doc', targetGeneration: 1 }, instancePaths: [['a'], ['b']], otherActiveRuns: [{ workflowRunId: 'other', instancePaths: [['z']] }] }] },
    cancel: { state: 'requested', requested: true, modelStopped: false, executions: [] }, workerUsage: null, nodes: [], adoption: [],
  } as unknown as DesignWorkflowRunControls;
  const lines = runConstraints({ run: wfRun('r1', 'x'), controls });
  assert.ok(lines.includes('当前执行：步骤 B'));
  assert.ok(lines.includes('Rhino 文档：本运行 2 个写入步骤依次写入'));
  assert.ok(lines.includes('Rhino 文档：另有 1 个未结束的工作流运行写入同一文档，写入串行进行'));
  assert.ok(lines.includes('已请求取消，等待宿主确认'));
});
