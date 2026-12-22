// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Task 4.4: dependency invalidation, verifiable data cache and explicit partial rerun over typed data.
import test from 'node:test';
import { targetIdentity } from '../src/working-set.js';
import { recordKey } from '../src/design-workflows/inputs.js';
import { digest, now } from '../src/store.js';
import assert from 'node:assert/strict';
import type { ExecutionSubmit, JsonValue } from '@aimo/contracts';
import { cacheInvalidation, cacheKey, type NodeOutputRecord } from '../src/design-workflows/node-cache.js';
import { readPortValues } from '../src/design-workflows/run-status.js';
import { recordKey } from '../src/design-workflows/inputs.js';
import { actor } from './support/round2.js';
import { numberPort, workflowFixture } from './support/workflow-fixture.js';

const height = (submit: ExecutionSubmit): number => submit.operationOrCode.kind === 'operation' ? submit.operationOrCode.parameters.height as number : NaN;
const doubled = (submit: ExecutionSubmit): Record<string, JsonValue> => ({ area: height(submit) * 2 });
const number = numberPort('height', 'input').schema;
const paths = (record: any, field: 'instances') => record[field].map((value: { instancePath: string[] }) => value.instancePath.join('/'));

/** A → B over a typed binding and an independent C, all reading one document; C is linked to B by reference/navigation only. */
async function graph(t: Parameters<typeof workflowFixture>[0]) {
  const f = await workflowFixture(t, { respond: doubled });
  const observationId = 'verified-baseline';
  f.service.store.put('design_content_observation', observationId, { observationId, projectId: f.project.projectId, identity: targetIdentity(f.target), target: f.target, generation: 4, contentHash: digest('document-content'), byteLength: 1, snapshotRef: { artifactId: 'baseline', version: 1 }, executionId: observationId, sequence: 1, observedAt: now(), changed: false, externalEdit: false, knownWrites: [] });
  f.service.store.put('design_content_head', recordKey(f.project.projectId, targetIdentity(f.target)), { observationId });
  const scale = await f.module('Scale', [numberPort('height', 'input'), numberPort('area', 'output')]);
  const node = (instanceId: string) => ({ instanceId, title: instanceId, kind: 'module' as const, moduleRef: { moduleId: scale.module.moduleId, version: 1 }, ports: [numberPort('height', 'input'), numberPort('area', 'output')], documentRoleId: 'model' });
  const frozen = await f.freeze('Cache graph', {
    documentRoles: [f.role()], nodes: [node('a'), node('b'), node('c')],
    relations: [
      { relationId: 'data', kind: 'data_binding', source: { nodeId: 'a', portId: 'area' }, target: { nodeId: 'b', portId: 'height' } },
      { relationId: 'ref', kind: 'references', source: { nodeId: 'b' }, target: { nodeId: 'c' } },
      { relationId: 'nav', kind: 'navigates_to', source: { nodeId: 'c' }, target: { nodeId: 'b' } },
    ],
    publicPorts: [
      { portId: 'h', title: 'H', direction: 'input', schema: number, target: { nodeId: 'a', portId: 'height' } },
      { portId: 'hc', title: 'HC', direction: 'input', schema: number, target: { nodeId: 'c', portId: 'height' } },
      { portId: 'out', title: 'Out', direction: 'output', schema: number, target: { nodeId: 'b', portId: 'area' } },
    ],
  });
  const inputs = (h: number, hc = 100) => [{ portId: 'h', schema: number, value: h }, { portId: 'hc', schema: number, value: hc }];
  const source = await f.runtime.submit(actor, frozen.input, { inputs: inputs(7) });
  await f.settled(source.runId);
  assert.equal(f.service.getRun(actor, source.runId).run.outcome, 'succeeded');
  assert.deepEqual(f.submissions.map(height).sort((l, r) => l - r), [7, 14, 100]);
  return { ...f, frozen, inputs, source, rerun: (clientRequestId: string, h: number, from?: string[][], hc?: number) => f.runtime.rerun(actor, { ...frozen.input, sourceWorkflowRunId: source.runId, clientRequestId, ...(from ? { fromInstancePaths: from } : {}) }, { inputs: inputs(h, hc) }) };
}

test('4.4 a changed input invalidates only its data branch; reference and navigation edges never propagate', async t => {
  const f = await graph(t);
  const before = structuredClone(f.service.store.require('design_workflow_run', f.source.runId));
  const preview = await f.runtime.previewRerun(actor, { ...f.frozen.input, sourceWorkflowRunId: f.source.runId, clientRequestId: 'preview' }, { inputs: f.inputs(8) });
  assert.equal(f.submissions.length, 3, 'preview never dispatches');
  const affected = preview.nodes.filter(node => node.affected).map(node => node.instancePath.join('/')).sort();
  assert.deepEqual(affected, ['a', 'b']);
  const rerun = await f.rerun('changed-a', 8);
  await f.settled(rerun.runId);
  assert.equal(f.service.getRun(actor, rerun.runId).run.outcome, 'succeeded');
  assert.deepEqual(f.submissions.slice(3).map(height), [8, 16], 'only A and its data dependent B run; C is reused');
  const record = f.service.store.require<any>('design_workflow_run', rerun.runId);
  assert.deepEqual(paths(record, 'instances'), ['a', 'b']);
  assert.deepEqual(record.rerun.reusedInstances.map((value: any) => value.instancePath.join('/')), ['c']);
  assert.deepEqual(f.service.store.require('design_workflow_run', f.source.runId), before, 'the old DAG and its evidence are unchanged');
  const values = readPortValues(f.runtime, actor, rerun.runId);
  assert.deepEqual(Object.fromEntries(values.nodes.map(node => [node.instancePath.join('/'), node.outputs[0]!.value])), { a: 16, b: 32, c: 200 }, 'reused C keeps its exact historical value');
});

test('4.4 rerunning a dependent reuses the verified upstream value; an unverifiable cache widens the rerun with its reason', async t => {
  const f = await graph(t);
  const reused = await f.rerun('from-b', 7, [['b']]);
  await f.settled(reused.runId);
  assert.deepEqual(f.submissions.slice(3).map(height), [14], 'B consumes A\'s cached value without re-executing A');
  const first = f.service.store.require<any>('design_workflow_run', reused.runId);
  assert.deepEqual(paths(first, 'instances'), ['b']); assert.equal(first.rerun.invalidations, undefined);
  // Break A's recorded cache identity: its value can no longer stand in for a computation.
  const key = recordKey(f.source.runId, JSON.stringify(['a']));
  const output = f.service.store.require<NodeOutputRecord>('design_workflow_node_outputs', key);
  f.service.store.put('design_workflow_node_outputs', key, { ...output, cacheParts: { ...output.cacheParts, parameters: { height: 999 } } });
  const widened = await f.rerun('from-b-unverified', 7, [['b']]);
  await f.settled(widened.runId);
  const record = f.service.store.require<any>('design_workflow_run', widened.runId);
  assert.deepEqual(paths(record, 'instances'), ['a', 'b']);
  assert.deepEqual(record.rerun.invalidations, [{ instancePath: ['a'], reason: 'outputs_unverified' }]);
  assert.deepEqual(f.submissions.slice(4).map(height), [7, 14]);
});

test('4.4 cache invalidation covers module, inputs, environment, baseline, adaptive and host effects', () => {
  const parts = { planning: 'deterministic' as const, moduleRef: { moduleId: 'm', version: 1 }, moduleContentHash: 'sha256:a', parameters: { height: 1 }, inputs: [{ portId: 'height', schema: number, valueHash: 'h1' }], environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [] }, target: 't', contentBaseline: 'sha256:base' };
  const record = (overrides: Partial<NodeOutputRecord> = {}, changed: Partial<typeof parts> = {}): NodeOutputRecord => { const cacheParts = { ...parts, ...changed }; return { runId: 'r', instancePath: ['a'], executionId: 'e', outputs: [], effects: 'read_only', cacheParts, cacheKey: cacheKey(cacheParts), ...overrides }; };
  assert.equal(cacheInvalidation(record(), parts), undefined);
  assert.equal(cacheInvalidation(undefined, parts), 'outputs_unverified');
  assert.equal(cacheInvalidation(record({ cacheKey: 'sha256:forged' }), parts), 'outputs_unverified');
  assert.equal(cacheInvalidation(record({}, { planning: 'adaptive' }), parts), 'adaptive_not_reusable');
  assert.equal(cacheInvalidation(record({ effects: 'writes_host' }), parts), 'host_effect', 'a cached artifact never proves a host write');
  assert.equal(cacheInvalidation(record(), { ...parts, moduleContentHash: 'sha256:b' }), 'module_changed');
  assert.equal(cacheInvalidation(record(), { ...parts, parameters: { height: 2 } }), 'input_changed');
  assert.equal(cacheInvalidation(record(), { ...parts, inputs: [{ portId: 'height', schema: { ...number, unit: 'mm' }, valueHash: 'h1' }] }), 'input_changed', 'unit/schema is part of the value identity');
  assert.equal(cacheInvalidation(record(), { ...parts, environment: { runtime: 'rhino', runtimeVersion: '8.1', plugins: [] } }), 'environment_changed');
  assert.equal(cacheInvalidation(record(), { ...parts, contentBaseline: 'sha256:other' }), 'baseline_changed');
  assert.equal(cacheInvalidation(record({}, { contentBaseline: null }), { ...parts, contentBaseline: 'sha256:other' }), undefined, 'an unobserved baseline cannot invent a change');
});

test('4.4 an existing output never completes a write to a different destination document', async t => {
  const f = await workflowFixture(t, { mutating: true, documents: 2, separateHostInstances: true });
  const writer = await f.module('Writer');
  const frozen = await f.freeze('Destination', { documentRoles: [f.role()], nodes: [{ instanceId: 'write', title: 'Write', kind: 'module', moduleRef: { moduleId: writer.module.moduleId, version: 1 }, ports: [], parameters: { height: 5, width: 1 }, documentRoleId: 'model' }], relations: [], publicPorts: [] }, [{ roleId: 'model', instancePath: [], entryId: 'document0' }]);
  const source = await f.runtime.submit(actor, frozen.input);
  await f.settled(source.runId);
  assert.equal(f.submissions.length, 1);
  const current = f.service.getWorkingSet(actor, f.conversation.conversationId);
  const other = await f.runtime.bindings.freeze(actor, frozen.snapshot.snapshotId, f.conversation.conversationId, current.revision, [{ roleId: 'model', instancePath: [], entryId: 'document1' }], 'other-destination');
  const preview = await f.runtime.previewRerun(actor, { ...frozen.input, bindingId: other.bindingId, sourceWorkflowRunId: source.runId, clientRequestId: 'preview-destination' });
  assert.deepEqual(preview.nodes.filter(node => node.affected).map(node => node.instancePath), [['write']]);
  const rerun = await f.runtime.rerun(actor, { ...frozen.input, bindingId: other.bindingId, sourceWorkflowRunId: source.runId, clientRequestId: 'destination' });
  await f.settled(rerun.runId);
  assert.equal(f.submissions.length, 2, 'the new destination is really written');
  assert.equal(JSON.stringify(f.submissions[1]!.target), JSON.stringify(f.targets[1]));
  const record = f.service.store.require<any>('design_workflow_run', rerun.runId);
  assert.deepEqual(record.rerun.reusedInstances, [], 'the old write is not reused for another document');
});
