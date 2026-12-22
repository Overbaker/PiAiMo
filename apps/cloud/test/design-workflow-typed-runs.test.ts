// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// Tasks 4.1 (atomic WorkflowRun admission, nodeInstancePath mapping) and 4.2 (fixed outer interface, in-node planning).
// Real Cloud + fake Connector; host receipts are fixtures, not Windows acceptance.
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ExecutionSubmit, JsonValue, TargetAddress } from '@aimo/contracts';
import { fauxAssistantMessage, fauxToolCall } from '../../../packages/durable-host/test/pi-support.js';
import { targetIncarnation, targetReference } from '../src/host/target-refs.js';
import { assertCallWithinContract, assertContractIntact, assertOuterDagPreserved, nodeContract } from '../src/design-workflows/node-contract.js';
import { readPortValues } from '../src/design-workflows/run-status.js';
import { actor, eventually } from './support/round2.js';
import { numberPort, workflowFixture } from './support/workflow-fixture.js';

const height = (submit: ExecutionSubmit): number => submit.operationOrCode.kind === 'operation' ? submit.operationOrCode.parameters.height as number : NaN;
const doubled = (submit: ExecutionSubmit): Record<string, JsonValue> => ({ area: height(submit) * 2 });
const number = numberPort('height', 'input').schema;

/** A → B over a typed binding, with a public input into A and a public output from B. */
async function typedChain(t: Parameters<typeof workflowFixture>[0]) {
  const f = await workflowFixture(t, { respond: doubled });
  const scale = await f.module('Scale', [numberPort('height', 'input'), numberPort('area', 'output')]);
  const ref = { moduleId: scale.module.moduleId, version: 1 };
  const node = (instanceId: string) => ({ instanceId, title: instanceId, kind: 'module' as const, moduleRef: ref, ports: [numberPort('height', 'input'), numberPort('area', 'output')], documentRoleId: 'model' });
  const frozen = await f.freeze('Typed chain', {
    documentRoles: [f.role()], nodes: [node('b'), node('a')],
    relations: [{ relationId: 'data', kind: 'data_binding', source: { nodeId: 'a', portId: 'area' }, target: { nodeId: 'b', portId: 'height' } }, { relationId: 'nav', kind: 'navigates_to', source: { nodeId: 'b' }, target: { nodeId: 'a' } }],
    publicPorts: [{ portId: 'h', title: 'Height', direction: 'input', schema: number, target: { nodeId: 'a', portId: 'height' } }, { portId: 'result', title: 'Result', direction: 'output', schema: number, target: { nodeId: 'b', portId: 'area' } }],
  });
  return { ...f, frozen };
}

test('4.1 typed public input and data binding flow through one atomic run with exact per-instance mapping', async t => {
  const f = await typedChain(t);
  const inputs = [{ portId: 'h', schema: number, value: 7 }];
  const [first, replay] = await Promise.all([f.runtime.submit(actor, f.frozen.input, { inputs }), f.runtime.submit(actor, f.frozen.input, { inputs })]);
  assert.equal(first.runId, replay.runId, 'a replayed request is idempotent');
  await f.settled(first.runId);
  const run = f.service.getRun(actor, first.runId).run;
  assert.equal(run.outcome, 'succeeded', JSON.stringify(run.error));
  assert.deepEqual(f.submissions.map(height), [7, 14], 'B receives exactly the value A produced');
  const view = f.runtime.read(actor, first.runId);
  assert.deepEqual(view.nodeExecutions.map(node => node.instancePath), [['a'], ['b']]);
  const [a, b] = view.nodeExecutions;
  assert.deepEqual(a!.executionIds, [f.submissions[0]!.executionId]);
  assert.deepEqual(b!.executionIds, [f.submissions[1]!.executionId]);
  // Outputs (metrics/candidates) stay on the instance that produced them.
  const values = readPortValues(f.runtime, actor, first.runId);
  assert.deepEqual(values.nodes.map(node => [node.instancePath, node.executionId, node.outputs.map(output => output.value)]), [[['a'], a!.executionIds[0], [14]], [['b'], b!.executionIds[0], [28]]]);
  assert.deepEqual(values.publicOutputs.map(output => [output.portId, 'missing' in output]), [['result', false]]);
  // An instance can never adopt another instance's execution as its outputs.
  const record = f.service.store.require<any>('design_workflow_run', first.runId);
  assert.throws(() => f.runtime.recordOutputs(actor, first.runId, record.instances[1], a!.executionIds[0]!, undefined, { planning: 'deterministic', moduleRef: null, moduleContentHash: null, parameters: {}, inputs: [], environment: null, target: '', contentBaseline: null }), /another execution/);
  assert.equal(f.service.store.all('run').length, 1); assert.equal(f.modelCalls(), 0); assert.deepEqual(f.errors, []);
});

test('4.1 a run keeps executing after the submitting browser disconnects', async t => {
  const f = await typedChain(t); f.hold();
  const headers = f.login();
  const controller = new AbortController();
  const response = await fetch(f.base + '/api/v1/design-workflow-runs', { method: 'POST', headers, body: JSON.stringify({ ...f.frozen.input, inputs: [{ portId: 'h', schema: number, value: 3 }] }), signal: controller.signal });
  assert.equal(response.status, 200);
  const accepted = await response.json() as { runId: string };
  // The browser subscribes to events, then goes away mid-run.
  const events = await fetch(f.base + `/api/v1/conversations/${f.conversation.conversationId}/events`, { headers, signal: controller.signal }).catch(() => undefined);
  controller.abort(); await events?.body?.cancel().catch(() => undefined);
  await eventually(() => f.submissions.length === 1, 'first node dispatched');
  f.release(); f.finish(f.submissions[0]!);
  await f.settled(accepted.runId);
  assert.equal(f.service.getRun(actor, accepted.runId).run.outcome, 'succeeded');
  assert.deepEqual(f.submissions.map(height), [3, 6]);
});

test('4.1 typed input mismatches, unknown ports and invalid values are refused before any run or dispatch', async t => {
  const f = await typedChain(t);
  const refused = async (inputs: unknown[], pattern: RegExp) => {
    await assert.rejects(f.runtime.submit(actor, { ...f.frozen.input, clientRequestId: 'refused-' + Math.random().toString(16).slice(2) }, { inputs: inputs as never }), pattern);
    assert.equal(f.service.store.all('run').length, 0); assert.equal(f.submissions.length, 0);
  };
  await refused([], /requires a value/);
  await refused([{ portId: 'h', schema: { ...number, unit: 'mm' }, value: 7 }], /exact public port schema, unit/);
  await refused([{ portId: 'h', schema: { ...number, collection: 'list' }, value: [7] }], /exact public port schema/);
  await refused([{ portId: 'h', schema: number, value: '7' }], /typed port shape/);
  await refused([{ portId: 'h', schema: number, value: 7 }, { portId: 'h', schema: number, value: 8 }], /each public input port once/);
  await refused([{ portId: 'missing', schema: number, value: 7 }], /each public input port once/);
});

test('4.1 same module twice keeps instance inputs, receipts and outputs isolated', async t => {
  const f = await workflowFixture(t, { respond: doubled });
  const scale = await f.module('Scale', [numberPort('height', 'input'), numberPort('area', 'output')]);
  const node = (instanceId: string) => ({ instanceId, title: instanceId, kind: 'module' as const, moduleRef: { moduleId: scale.module.moduleId, version: 1 }, ports: [numberPort('height', 'input'), numberPort('area', 'output')], documentRoleId: 'model' });
  const frozen = await f.freeze('Twins', { documentRoles: [f.role()], nodes: [node('left'), node('right')], relations: [], publicPorts: [
    { portId: 'l', title: 'L', direction: 'input', schema: number, target: { nodeId: 'left', portId: 'height' } },
    { portId: 'r', title: 'R', direction: 'input', schema: number, target: { nodeId: 'right', portId: 'height' } },
  ] });
  f.hold();
  const accepted = await f.runtime.submit(actor, frozen.input, { inputs: [{ portId: 'r', schema: number, value: 5 }, { portId: 'l', schema: number, value: 2 }] });
  await eventually(() => f.submissions.length === 2, 'independent reads dispatched concurrently');
  f.release(); for (const submit of f.submissions) f.finish(submit);
  await f.settled(accepted.runId);
  const values = readPortValues(f.runtime, actor, accepted.runId);
  const byPath = Object.fromEntries(values.nodes.map(node => [node.instancePath.join('/'), node.outputs[0]!.value]));
  assert.deepEqual(byPath, { left: 4, right: 10 });
  const view = f.runtime.read(actor, accepted.runId);
  assert.equal(new Set(view.nodeExecutions.flatMap(node => node.executionIds)).size, 2);
});

test('4.2 the outer DAG, target and effect ceiling of an accepted node cannot be changed by planning', () => {
  const target: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', documentId: 'doc-a', targetGeneration: 1 };
  const other: TargetAddress = { ...target, documentId: 'doc-b' };
  const contract = nodeContract({ instancePath: ['node'], planning: 'adaptive', target, effects: 'read_only', ports: { inputs: [], outputs: [] }, dependencyPaths: [['up']] });
  assertContractIntact(contract);
  assert.throws(() => assertContractIntact({ ...contract, effects: 'writes_host' }), /accepted outer contract/);
  assert.throws(() => assertContractIntact({ ...contract, dependencyPaths: [] }), /accepted outer contract/);
  const catalog = { operations: [{ name: 'read', version: '1', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', parameterSchema: {}, fileParameterPointers: [], description: '', mutability: 'read_only' }, { name: 'write', version: '1', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', parameterSchema: {}, fileParameterPointers: [], description: '', mutability: 'mutating' }] } as never;
  assertCallWithinContract(contract, { kind: 'operation', name: 'read', version: '1', parameters: {} }, target, catalog);
  assert.throws(() => assertCallWithinContract(contract, { kind: 'operation', name: 'read', version: '1', parameters: {} }, other, catalog), /only act on its accepted document/);
  assert.throws(() => assertCallWithinContract(contract, { kind: 'operation', name: 'write', version: '1', parameters: {} }, target, catalog), /read-only/);
  assert.throws(() => assertCallWithinContract(contract, { kind: 'code', lane: 'CSharpCode', codeArtifactRef: { artifactId: 'x', version: 1 } } as never, target, catalog), /read-only/, 'unregistered code counts as a write');
  assert.throws(() => assertCallWithinContract({ ...contract, effects: 'writes_host' }, { kind: 'operation', name: 'write', version: '1', parameters: {} }, target, catalog, { name: 'new.3dm' }), /cannot create documents/);
  const plan = { mapping: { '1': 's1', '2': 's2' }, plan: { steps: [{ stepId: 's1', dependencies: [], status: 'pending' }, { stepId: 's2', dependencies: ['s1'], status: 'pending' }] } };
  const instances = [{ instancePath: ['up'], dependencies: [] }, { instancePath: ['node'], dependencies: [0] }];
  assertOuterDagPreserved(plan, instances);
  assert.throws(() => assertOuterDagPreserved({ ...plan, plan: { steps: [plan.plan.steps[0]!, { ...plan.plan.steps[1]!, dependencies: [] }] } }, instances), /submit a new workflow snapshot/);
  assert.throws(() => assertOuterDagPreserved({ ...plan, plan: { steps: [plan.plan.steps[0]!, { ...plan.plan.steps[1]!, status: 'skipped' }] } }, instances), /submit a new workflow snapshot/);
});

test('4.1/4.2 adaptive nodes reuse worker tasks and their narrowed child conversation', async t => {
  const f = await workflowFixture(t);
  const targetRef = targetReference(f.target.deviceId, targetIncarnation(f.target));
  let turns = 0;
  f.durable.faux.setResponses(Array.from({ length: 8 }, () => async (transcript) => {
    turns++;
    const executions = transcript.messages.filter(message => message.role === 'toolResult' && message.toolName === 'aimo_execute');
    const waited = transcript.messages.some(message => message.role === 'toolResult' && message.toolName === 'aimo_execution');
    if (!executions.length) return fauxAssistantMessage(fauxToolCall('aimo_execute', { targetRef, call: { kind: 'operation', name: 'program_test', version: '1.0', parameters: { height: 4 } } }, { id: 'node-execute' }), { stopReason: 'toolUse' });
    const content = executions[0]!.content.find(value => value.type === 'text');
    const result = JSON.parse(content && 'text' in content ? content.text : '{}');
    if (!waited) return fauxAssistantMessage(fauxToolCall('aimo_execution', { action: 'wait', executionIds: [result.executionId] }, { id: 'node-wait' }), { stopReason: 'toolUse' });
    return fauxAssistantMessage('Checked the node.');
  }));
  const frozen = await f.freeze('Adaptive', { documentRoles: [f.role()], nodes: [{ instanceId: 'design', kind: 'action', title: 'Design', ports: [], documentRoleId: 'model' }], relations: [], publicPorts: [] });
  const accepted = await f.runtime.submit(actor, frozen.input); await f.settled(accepted.runId);
  assert.equal(f.service.getRun(actor, accepted.runId).run.outcome, 'succeeded');
  assert.ok(turns >= 3); assert.deepEqual(f.submissions.map(height), [4]);
  assert.deepEqual(f.runtime.read(actor, accepted.runId).nodeExecutions.map(node => [node.instancePath, node.executionIds]), [[['design'], [f.submissions[0]!.executionId]]]);
  const tasks = (await f.durable.runtime.storage.scanTasks({}, 100, undefined, (await import('../../../packages/durable-host/test/pi-support.js')).BACKGROUND_CONTEXT)).items;
  assert.equal(tasks.filter(task => task.kind === 'aimo.worker').length, 1);
  assert.equal(tasks.filter(task => task.kind === 'aimo.worker_supervisor').length, 1);
  assert.equal(f.service.store.all('run').length, 1);
});

test('4.1 nodes without an execution adapter or document role are refused before any run exists', async t => {
  const f = await workflowFixture(t);
  const unbound = await f.freeze('Unbound action', { nodes: [{ instanceId: 'design', kind: 'action', title: 'Design', ports: [] }], relations: [], publicPorts: [] });
  await assert.rejects(f.runtime.submit(actor, unbound.input), /exact frozen document-role binding/);
  const adapter = await f.freeze('Adapter', { nodes: [{ instanceId: 'convert', kind: 'adapter', title: 'Convert', ports: [] }], relations: [], publicPorts: [] });
  await assert.rejects(f.runtime.submit(actor, adapter.input), /no workflow execution adapter/);
  assert.equal(f.service.store.all('run').length, 0); assert.equal(f.submissions.length, 0); assert.equal(f.modelCalls(), 0);
});

test('D1/T1: adaptive repair retains the failed attempt and delivers only its successful evidence', async t => {
  const f = await workflowFixture(t); f.hold();
  const targetRef = targetReference(f.target.deviceId, targetIncarnation(f.target));
  f.durable.faux.setResponses(Array.from({ length: 12 }, () => async transcript => {
    const executions = transcript.messages.filter(message => message.role === 'toolResult' && message.toolName === 'aimo_execute');
    const waits = transcript.messages.filter(message => message.role === 'toolResult' && message.toolName === 'aimo_execution');
    if (executions.length <= waits.length && executions.length < 2) return fauxAssistantMessage(fauxToolCall('aimo_execute', { targetRef, call: { kind: 'operation', name: 'program_test', version: '1.0', parameters: { height: 4 + executions.length } } }, { id: 'repair-execute-' + executions.length }), { stopReason: 'toolUse' });
    if (waits.length < executions.length) {
      const content = executions.at(-1)!.content.find(value => value.type === 'text');
      const result = JSON.parse(content && 'text' in content ? content.text : '{}');
      return fauxAssistantMessage(fauxToolCall('aimo_execution', { action: 'wait', executionIds: [result.executionId] }, { id: 'repair-wait-' + waits.length }), { stopReason: 'toolUse' });
    }
    return fauxAssistantMessage('Repaired and verified the node.');
  }));
  const frozen = await f.freeze('Adaptive repair', { documentRoles: [f.role()], nodes: [{ instanceId: 'repair', kind: 'action', title: 'Repair', ports: [], documentRoleId: 'model' }], relations: [], publicPorts: [] });
  const run = await f.runtime.submit(actor, frozen.input);
  await eventually(() => f.submissions.length === 1, 'first repair attempt');
  f.finish(f.submissions[0]!, result => { result.snapshot.outcome = 'failed'; result.report!.status = 'failed'; result.report!.success = false; result.report!.code = 'FixtureFailure'; });
  await eventually(() => f.submissions.length === 2, 'second repair attempt');
  f.release(); f.finish(f.submissions[1]!); await f.settled(run.runId);
  assert.equal(f.service.getRun(actor, run.runId).run.outcome, 'succeeded');
  assert.deepEqual(f.runtime.read(actor, run.runId).nodeExecutions[0]!.executionIds, f.submissions.map(submit => submit.executionId));
  assert.deepEqual(f.runtime.readProjection(actor, run.runId).nodes[0]!.sourceExecutionIds, [f.submissions[1]!.executionId]);
});

for (const adaptive of [false, true]) test('Durable workflow admission reports an unselected extension before creating records: ' + (adaptive ? 'workers' : 'design-workflows'), async t => {
  const f = await workflowFixture(t), module = await f.module('Gate');
  const frozen = await f.freeze('Gated', { documentRoles: [f.role()], nodes: [adaptive ? { instanceId: 'node', kind: 'action', title: 'Node', ports: [], documentRoleId: 'model' } : { instanceId: 'node', kind: 'module', title: 'Node', moduleRef: { moduleId: module.module.moduleId, version: 1 }, ports: [], documentRoleId: 'model' }], relations: [], publicPorts: [] });
  await f.durable.composition.configure(f.http.durable.durableId(f.conversation.conversationId), { expectedRevision: 0, extensions: adaptive ? ['aimo-core', 'design-workflows'] : ['aimo-core'] });
  const response = await fetch(f.base + '/api/v1/design-workflow-runs', { method: 'POST', headers: f.login(), body: JSON.stringify(frozen.input) });
  assert.equal(response.status, 409);
  assert.equal((await response.json() as { code: string }).code, adaptive ? 'workflow_workers_not_selected' : 'workflow_extension_not_selected');
  assert.equal(f.service.store.all('run').length, 0); assert.equal(f.submissions.length, 0);
});

test('workflow task projections replace the current run without reopening prior chat history', async t => {
  const f = await typedChain(t);
  f.durable.faux.setResponses([fauxAssistantMessage(fauxToolCall('aimo_complete', { summary: 'Recorded the note.', deliverables: [] }, { id: 'prior-complete' }), { stopReason: 'toolUse' }), fauxAssistantMessage('Recorded the note.')]);
  const chat = await f.http.durable.submit(actor, f.conversation.conversationId, { clientRequestId: 'prior-chat', intent: 'A note before the workflow.', boardId: f.project.defaultBoardId, expectedBoardRevision: f.service.board(actor, f.project.defaultBoardId).revision, inputArtifactRefs: [], selectionRefs: [], annotations: [] });
  await eventually(() => f.service.getRun(actor, chat.runId).run.phase === 'terminal', 'prior chat');
  const revision = f.service.getRun(actor, chat.runId).run.revision;
  const accepted = await f.runtime.submit(actor, f.frozen.input, { inputs: [{ portId: 'h', schema: number, value: 3 }] });
  await f.settled(accepted.runId);
  assert.equal(f.service.store.get('durable_active_run', f.conversation.conversationId), accepted.runId);
  assert.equal(f.service.getRun(actor, chat.runId).run.phase, 'terminal');
  assert.equal(f.service.getRun(actor, chat.runId).run.revision, revision);
  assert.equal(f.service.getRun(actor, accepted.runId).run.outcome, 'succeeded');
  assert.equal(f.service.getRun(actor, accepted.runId).metrics.modelTurns, 0);
});
