// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WebSocket } from 'ws';
import { assertContract, PROGRAM_MEDIA_TYPE } from '@aimo/contracts';
import type { ExecutionSubmit, ExecutionResult, TargetAddress } from '@aimo/contracts';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { projectTranscript } from '../src/pi.js';
import { DesignWorkflows } from '../src/design-workflows/service.js';
import { WorkflowRuns } from '../src/design-workflows/runs.js';
import { workflowDurable } from './support/workflow-durable.js';
import { actor, account, eventually, executionResult } from './support/round2.js';
import { CloudError, digest, id, now, bytesHash } from '../src/store.js';

async function fixture(t: TestContext, code = false) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-workflow-run-'));
  let modelCalls = 0;
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [account], taskProgress: true, piFactory: { history: projectTranscript, open: async () => { modelCalls++; throw Error('A deterministic workflow must not open a model'); } } });
  const durable = await workflowDurable(service, directory);
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000', designWorkflows: true, durable }); await http.listen(0);
  const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const project = service.createProject(actor, 'Workflow'), conversation = await http.durable.create(actor, project.projectId, { title: 'Execution scope' });
  const pairing = service.devices.pairing(actor.principalId, 'Workflow fixture');
  const credentials = service.devices.pair({ pairingId: pairing.pairingId, pairingCode: pairing.pairingCode, connectorInstanceId: id(), connectorVersion: '0.1.0', deviceIdentity: id() });
  const target: TargetAddress = { kind: 'host_selector', deviceId: credentials.deviceId, hostInstanceId: id(), targetKind: 'Rhino', scope: 'RhinoDocument', documentId: id(), targetGeneration: 4 };
  const socket = new WebSocket('ws://127.0.0.1:' + address.port + '/connector/v1/channel', { headers: { Authorization: 'Bearer ' + credentials.deviceCredential } });
  const submissions: ExecutionSubmit[] = [], errors: unknown[] = []; let epoch = '', held = false;
  const send = (kind: string, payload: unknown, commandId = id()) => socket.send(JSON.stringify(assertContract('DeviceEnvelope', { schemaVersion: 'aimo/v1', connectionEpoch: epoch, kind, commandId, sentAt: now(), payload })));
  const routerIds = new Map<string, string>();
  const finish = (submit: ExecutionSubmit, change?: (result: ExecutionResult) => void) => {
    const result = executionResult(submit.executionId);
    if (!routerIds.has(submit.executionId)) routerIds.set(submit.executionId, result.snapshot.routerRunId!);
    result.snapshot.routerRunId = routerIds.get(submit.executionId)!;
    result.report!.target = { ...submit.target, ...(submit.target.kind === 'host_selector' ? { targetGeneration: code ? 5 + submissions.indexOf(submit) : 4 } : {}) }; change?.(result); send('execution.result', result);
  };
  socket.on('open', () => socket.send(JSON.stringify({ schemaVersion: 'aimo/handshake/v1', kind: 'hello', deviceId: credentials.deviceId, connectorInstanceId: id(), connectorVersion: '0.1.0', supportedVersions: ['aimo/v1'], capabilities: { maxConcurrentExecutions: 16, supportsArtifacts: true, supportsCancel: true, supportsHostContinuation: false }, unsettledExecutions: [] })));
  socket.on('message', bytes => { try {
    const envelope = JSON.parse(bytes.toString());
    if (envelope.kind === 'welcome') { epoch = envelope.connectionEpoch; return; }
    if (envelope.kind === 'discovery.request') send('discovery.result', { targets: { deviceId: credentials.deviceId, observedAt: now(), completeness: 'complete', targets: [{ target, availability: 'Ready', displayName: 'Exact document', observation: { state: 'available', observedAt: now() } }] }, capabilities: { deviceId: credentials.deviceId, catalogHash: digest([]), observedAt: now(), completeness: 'complete', routerStatus: 'Ready', hostStatus: 'Ready', codeLanes: ['CSharpCode'], supportsHostContinuation: false, runtimeEnvironments: [{ hostInstanceId: target.hostInstanceId, observedAt: now(), runtime: 'rhino', runtimeVersion: '8', complete: true, assemblies: [] }], operations: [{ name: 'program_test', version: '1.0', source: 'host', targetKind: 'Rhino', scope: 'RhinoDocument', parameterSchema: { type: 'object', properties: { height: { type: 'number' } }, required: ['height'], additionalProperties: false }, fileParameterPointers: [], description: 'Read fixture', mutability: 'read_only' }] } }, envelope.commandId);
    if (envelope.kind === 'execution.submit') { submissions.push(envelope.payload); if (!held) finish(envelope.payload); }
    if (envelope.kind === 'error') errors.push(envelope.payload);
  } catch (error) { errors.push(error); } });
  t.after(async () => { socket.terminate(); await http.close(); rmSync(directory, { recursive: true, force: true }); });
  await eventually(() => service.devices.observed(credentials.deviceId).targets.targets.length > 0, 'fixture discovery');
  const scope = service.updateWorkingSet(actor, conversation.conversationId, { expectedRevision: 0, routingMode: 'auto', entries: [{ entryId: 'document', target, role: code ? 'edit' : 'read', label: 'Exact document', provenance: 'user' }] });
  await durable.snapshotRefresh(http.durable.authorize(actor, conversation.conversationId), { reason: 'workflow fixture scope' });
  const runtime = new WorkflowRuns(service, undefined, durable.workflows);
  const upload = async (name: string, content: string, kind: 'code' | 'json', mediaType: string) => {
    const bytes = Buffer.from(content);
    const ticket = service.artifacts.create(actor, project.projectId, { name, mediaType, kind, purpose: 'reference', size: bytes.length, parentRefs: [] });
    const response = await fetch(`http://127.0.0.1:${address.port}` + new URL(ticket.uploadUrl, 'http://localhost').pathname, { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.uploadToken, 'Content-Type': 'application/octet-stream' }, body: bytes });
    assert.equal(response.status, 200);
    return service.artifacts.complete(actor, ticket.uploadId, { size: bytes.length, contentHash: bytesHash(bytes) }).artifactRef;
  };
  const execution = code ? { kind: 'code', lane: 'CSharpCode', templateRef: await upload('Height.cs', 'var height = {{aimo:height}};', 'code', 'text/plain') } : { kind: 'operation', name: 'program_test', version: '1.0', baseParameters: {} };
  const programRef = await upload('Query.json', JSON.stringify({ schemaVersion: 'aimo/parameter-program/v1', title: 'Query', execution, parameters: [{ name: 'height', label: 'Height', type: 'number', default: 10 }], values: { height: 10 }, inputBindings: [] }), 'json', PROGRAM_MEDIA_TYPE);
  const module = runtime.modules.create(actor, project.projectId, { kind: 'parameter_program', title: 'Query', entry: 'Query.json', files: [{ path: 'Query.json', artifactRef: programRef }], programRef, ports: [], environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [] }, effects: code ? 'writes_host' : 'read_only' });
  const workflows = new DesignWorkflows(service.store, (actor, projectId) => { service.project(actor, projectId); }, runtime.modules);
  const workflow = workflows.create(actor, project.projectId, 'Two-step query');
  workflows.update(actor, workflow.workflow.workflowId, { expectedRevision: 0, title: 'Two-step query', documentRoles: [{ roleId: 'model', title: 'Model', targetKind: 'Rhino', scope: 'RhinoDocument', use: code ? 'edit' : 'read', requiredOperations: [{ name: 'program_test', version: '1.0' }] }], nodes: ['second', 'first'].map(instanceId => ({ instanceId, title: instanceId, kind: 'module', moduleRef: { moduleId: module.module.moduleId, version: 1 }, ports: [], parameters: { height: instanceId === 'first' ? 10 : 20 }, documentRoleId: 'model' })), relations: [{ relationId: 'order', kind: 'depends_on', source: { nodeId: 'first' }, target: { nodeId: 'second' } }, { relationId: 'reference-back', kind: 'references', source: { nodeId: 'second' }, target: { nodeId: 'first' } }], publicPorts: [] });
  const snapshot = workflows.freeze(actor, workflow.workflow.workflowId, 1, 'freeze');
  const binding = await runtime.bindings.freeze(actor, snapshot.snapshotId, conversation.conversationId, scope.revision, [], 'bindings');
  const input = { snapshotId: snapshot.snapshotId, bindingId: binding.bindingId, boardId: project.defaultBoardId, expectedBoardRevision: 0, clientRequestId: 'run' };
  return { service, runtime, input, submissions, errors, workflows, workflow, project, conversation, base: `http://127.0.0.1:${address.port}`, modelCalls: () => modelCalls, hold: () => { held = true; }, release: () => { held = false; }, finish, send };
}

test('a frozen deterministic workflow uses one run, existing plan dependencies and distinct execution receipts', async t => {
  const f = await fixture(t);
  const [first, replay] = await Promise.all([f.runtime.submit(actor, f.input), f.runtime.submit(actor, f.input)]);
  assert.equal(first.runId, replay.runId);
  await eventually(() => f.service.getRun(actor, first.runId).run.phase === 'terminal', 'workflow did not settle');
  const run = f.service.getRun(actor, first.runId).run;
  assert.equal(run.outcome, 'succeeded', JSON.stringify(run.error));
  assert.equal(f.modelCalls(), 0); assert.equal(f.submissions.length, 2);
  assert.deepEqual(f.submissions.map(value => value.operationOrCode.kind === 'operation' ? value.operationOrCode.parameters.height : null), [10, 20]);
  const view = f.runtime.read(actor, first.runId);
  assert.deepEqual(view.nodeExecutions.map(node => node.instancePath), [['first'], ['second']]);
  assert.equal(new Set(view.nodeExecutions.flatMap(node => node.executionIds)).size, 2);
  const tasks = f.service.store.require<any>('design_workflow_task_projection', first.runId);
  assert.ok(Object.values<any>(tasks.nodes).every(node => node.state === 'completed'));
  assert.equal(Object.values<any>(tasks.nodes)[1].dependencies.length, 1);
  assert.equal(f.service.store.all('run').length, 1); assert.deepEqual(f.errors, []);
});

test('workflow admission rollback prevents the queued run from starting', async t => {
  const f = await fixture(t), put = f.service.store.put.bind(f.service.store);
  f.service.store.put = (bucket, key, value) => { if (bucket === 'design_workflow_run_receipt') throw Error('workflow receipt failure'); put(bucket, key, value); };
  try { await assert.rejects(f.runtime.submit(actor, f.input), /workflow receipt failure/); }
  finally { f.service.store.put = put; }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.service.store.all('run').length, 0); assert.equal(f.service.store.all('design_workflow_run').length, 0);
  assert.equal(f.submissions.length, 0); assert.equal(f.modelCalls(), 0);
});

test('successful compilation cannot turn failed workflow execution into completion or dispatch its dependent', async t => {
  const f = await fixture(t, true); f.hold(); const accepted = await f.runtime.submit(actor, f.input);
  await eventually(() => f.submissions.length === 1, 'first execution');
  f.finish(f.submissions[0]!, result => { result.snapshot.outcome = 'failed'; result.report!.success = false; result.report!.status = 'failed'; result.report!.code = 'FixtureFailure'; result.report!.compilation = { phase: 'Succeeded', succeeded: true, diagnostics: [] }; });
  await eventually(() => f.service.getRun(actor, accepted.runId).run.phase === 'terminal', 'failed workflow');
  assert.equal(f.service.getRun(actor, accepted.runId).run.outcome, 'failed');
  assert.equal(f.submissions.length, 1);
  assert.deepEqual(f.runtime.read(actor, accepted.runId).nodeExecutions[1]!.executionIds, []);
});

test('unknown workflow effects are reconciled before resuming only the unfinished instance', async t => {
  const f = await fixture(t); f.hold(); const accepted = await f.runtime.submit(actor, f.input);
  await eventually(() => f.submissions.length === 1, 'first execution');
  f.finish(f.submissions[0]!, result => { result.sourceEvidence = 'unresolved'; result.report = null; result.snapshot.outcome = 'unknown'; result.snapshot.resultCompleteness = 'pending'; result.snapshot.dispatchState = 'observed_running'; });
  await eventually(() => f.service.store.all<any>('execution').some(value => value.snapshot.outcome === 'unknown' && value.snapshot.dispatchState === 'observed_running'), 'unknown workflow');
  await assert.rejects(f.runtime.rerun(actor, { ...f.input, sourceWorkflowRunId: accepted.runId, clientRequestId: 'rerun-before-reconcile', fromInstancePaths: [['first']] }), /Reconcile unknown effects/);
  assert.equal(f.service.store.all('run').length, 1, 'an unresolved effect never admits a replacement run');
  let run = f.service.getRun(actor, accepted.runId).run;
  f.finish(f.submissions[0]!, result => { result.snapshot.revision = 5; });
  await eventually(() => f.service.getRun(actor, accepted.runId).run.executionSummaries[0]?.outcome === 'succeeded', 'late execution result');
  f.release(); run = f.service.getRun(actor, accepted.runId).run;
  await eventually(() => f.service.getRun(actor, accepted.runId).run.phase === 'terminal', 'resumed workflow');
  assert.equal(f.service.getRun(actor, accepted.runId).run.outcome, 'succeeded', JSON.stringify(f.service.getRun(actor, accepted.runId).run.error));
  assert.equal(f.submissions.length, 2); assert.equal(f.modelCalls(), 0); assert.deepEqual(f.errors, []);
});

test('explicit partial rerun creates a new immutable run, reuses verified upstream evidence and ignores reverse reference edges', async t => {
  const f = await fixture(t), accepted = await f.runtime.submit(actor, f.input);
  await eventually(() => f.service.getRun(actor, accepted.runId).run.phase === 'terminal', 'source workflow');
  const sourceBefore = structuredClone(f.service.store.require('design_workflow_run', accepted.runId));
  const request = { ...f.input, sourceWorkflowRunId: accepted.runId, clientRequestId: 'partial-second', fromInstancePaths: [['second']] };
  const [rerun, replay] = await Promise.all([f.runtime.rerun(actor, request), f.runtime.rerun(actor, request)]);
  assert.equal(rerun.runId, replay.runId); assert.notEqual(rerun.runId, accepted.runId);
  await eventually(() => f.service.getRun(actor, rerun.runId).run.phase === 'terminal', 'partial rerun');
  assert.deepEqual(f.submissions.map(value => value.operationOrCode.kind === 'operation' ? value.operationOrCode.parameters.height : null), [10, 20, 20]);
  const record = f.service.store.require<any>('design_workflow_run', rerun.runId);
  assert.deepEqual(record.instances.map((value: any) => value.instancePath), [['second']]);
  assert.deepEqual(record.rerun.invalidatedInstancePaths, [['second']]);
  assert.deepEqual(record.rerun.reusedInstances.map((value: any) => value.instancePath), [['first']]);
  assert.deepEqual(f.service.store.require('design_workflow_run', accepted.runId), sourceBefore, 'rerun must not rewrite the old DAG snapshot');
  const repeated = await f.runtime.rerun(actor, { ...request, sourceWorkflowRunId: rerun.runId, clientRequestId: 'partial-second-again' });
  await eventually(() => f.service.getRun(actor, repeated.runId).run.phase === 'terminal', 'repeated partial rerun');
  assert.deepEqual(f.submissions.map(value => value.operationOrCode.kind === 'operation' ? value.operationOrCode.parameters.height : null), [10, 20, 20, 20], 'repeated partial rerun retains the full source lineage without expanding to first');
  assert.equal(f.service.store.all('run').length, 3); assert.equal(f.modelCalls(), 0); assert.deepEqual(f.errors, []);
});

test('partial rerun rejects contradictory completion evidence and unavailable retained artifacts', async t => {
  const f = await fixture(t), accepted = await f.runtime.submit(actor, f.input);
  await eventually(() => f.service.getRun(actor, accepted.runId).run.phase === 'terminal', 'source workflow');
  const executions = f.service.store.all<any>('execution').filter(value => value.submit.runId === accepted.runId);
  const first = executions.find(value => value.submit.operationOrCode.parameters.height === 10)!;
  const routerRunId = first.snapshot.routerRunId;
  first.result.snapshot.routerRunId = id(); f.service.store.put('execution', first.submit.executionId, first);
  await assert.rejects(f.runtime.rerun(actor, { ...f.input, sourceWorkflowRunId: accepted.runId, clientRequestId: 'contradictory', fromInstancePaths: [['second']] }), /authoritative successful evidence/);
  assert.equal(f.service.store.all('run').length, 1);
  delete first.snapshot.routerRunId; delete first.result.snapshot.routerRunId; f.service.store.put('execution', first.submit.executionId, first);
  await assert.rejects(f.runtime.rerun(actor, { ...f.input, sourceWorkflowRunId: accepted.runId, clientRequestId: 'missing-router-id', fromInstancePaths: [['second']] }), /authoritative successful evidence/);
  assert.equal(f.service.store.all('run').length, 1);
  first.snapshot.routerRunId = routerRunId; first.result.snapshot.routerRunId = routerRunId;
  first.snapshot.dispatchState = 'observed_running'; first.result.snapshot.dispatchState = 'observed_running'; f.service.store.put('execution', first.submit.executionId, first);
  await assert.rejects(f.runtime.rerun(actor, { ...f.input, sourceWorkflowRunId: accepted.runId, clientRequestId: 'nonterminal-success', fromInstancePaths: [['second']] }), /authoritative successful evidence/);
  assert.equal(f.service.store.all('run').length, 1);
  first.snapshot.dispatchState = 'terminal'; first.result.snapshot.dispatchState = 'terminal';
  const missing = { artifactId: id(), version: 1 }; first.snapshot.artifactRefs = [missing]; first.result.snapshot.artifactRefs = [missing];
  f.service.store.put('execution', first.submit.executionId, first);
  await assert.rejects(f.runtime.rerun(actor, { ...f.input, sourceWorkflowRunId: accepted.runId, clientRequestId: 'missing-artifact', fromInstancePaths: [['second']] }), /retained upstream artifact/);
  assert.equal(f.service.store.all('run').length, 1);
});

test('partial rerun never reuses a prior host write as proof of a new upstream effect', async t => {
  const f = await fixture(t, true), accepted = await f.runtime.submit(actor, f.input);
  await eventually(() => f.service.getRun(actor, accepted.runId).run.phase === 'terminal', 'source workflow');
  await assert.rejects(f.runtime.rerun(actor, { ...f.input, sourceWorkflowRunId: accepted.runId, clientRequestId: 'host-effect', fromInstancePaths: [['second']] }), /host effect/);
  assert.equal(f.service.store.all('run').length, 1); assert.equal(f.submissions.length, 2);
});

test('workflow cancellation waits for the real native outcome and never starts the next step', async t => {
  const f = await fixture(t); f.hold(); const accepted = await f.runtime.submit(actor, f.input);
  await eventually(() => f.submissions.length === 1, 'first execution');
  await f.runtime.stop(actor, accepted.runId);
  await eventually(() => f.service.getRun(actor, accepted.runId).run.cancelSummary.modelStopped, 'adapter stopped');
  assert.equal(f.service.getRun(actor, accepted.runId).run.phase, 'cancelling', 'The task stopped while its effect is still unknown.');
  f.finish(f.submissions[0]!, result => { result.snapshot.outcome = 'cancelled'; result.snapshot.cancelState = 'acknowledged'; result.snapshot.revision = 5; result.report!.success = false; result.report!.status = 'cancelled'; result.report!.code = 'Cancelled'; });
  await eventually(() => f.service.getRun(actor, accepted.runId).run.phase === 'terminal', 'cancelled workflow');
  assert.equal(f.service.getRun(actor, accepted.runId).run.outcome, 'cancelled'); assert.equal(f.submissions.length, 1);
});

test('workflow HTTP admission and projection enforce CSRF and use the frozen graph after draft edits', async t => {
  const f = await fixture(t); f.hold();
  const login = f.service.auth.login('round2', 'round2-test-only');
  const headers = { Cookie: 'aimo_session=' + login.sessionId, Origin: 'http://127.0.0.1:3000', 'X-CSRF-Token': login.session.csrfToken, 'Content-Type': 'application/json' };
  const post = (csrf = login.session.csrfToken) => fetch(f.base + '/api/v1/design-workflow-runs', { method: 'POST', headers: { ...headers, 'X-CSRF-Token': csrf }, body: JSON.stringify(f.input) });
  assert.equal((await post('')).status, 403); assert.equal(f.submissions.length, 0);
  const response = await post(); assert.equal(response.status, 200);
  const accepted = await response.json() as import('@aimo/contracts').DesignWorkflowRun;
  assert.equal(accepted.bindingSnapshotId, f.input.bindingId);
  await eventually(() => f.submissions.length === 1, 'first execution');
  const draft = f.workflows.read(actor, f.workflow.workflow.workflowId).draft;
  f.workflows.update(actor, draft.workflowId, { expectedRevision: draft.revision, title: 'Changed after acceptance', nodes: draft.nodes.map(node => ({ ...node, parameters: { height: 999 } })), relations: draft.relations, publicPorts: [] });
  f.release(); f.finish(f.submissions[0]!);
  await eventually(() => f.service.getRun(actor, accepted.runId).run.phase === 'terminal', 'workflow finishes');
  const read = await fetch(f.base + '/api/v1/design-workflow-runs/' + accepted.runId, { headers }); assert.equal(read.status, 200);
  const view = await read.json() as any;
  assert.equal(view.nodeExecutions.length, 2); assert.equal(view.bindings[0].entryId, 'document');
  assert.deepEqual(f.submissions.map(value => value.operationOrCode.kind === 'operation' ? value.operationOrCode.parameters.height : null), [10, 20]);
  assert.equal((await (await post()).json() as any).runId, accepted.runId);
  assert.equal((await f.runtime.submit(actor, f.input)).runId, accepted.runId); assert.equal(f.submissions.length, 2);
});

const refusal = (code: string, details: Record<string, unknown>) => (error: unknown) => {
  assert.ok(error instanceof CloudError, String(error)); assert.equal(error.error.code, code); assert.deepEqual(error.error.details, details); return true;
};
const numberSchema = { dataType: 'number', schemaVersion: 'v1', collection: 'single' } as const;
const role = { roleId: 'model', title: 'Model', targetKind: 'Rhino' as const, scope: 'RhinoDocument' as const, use: 'read' as const, requiredOperations: [] };

test('unsupported or unbound workflow nodes are refused on their exact instance before creating any run', async t => {
  const f = await fixture(t);
  const refused = async (title: string, nodes: any[], documentRoles: any[] | undefined, check: (error: unknown) => boolean) => {
    const flow = f.workflows.create(actor, f.project.projectId, title);
    f.workflows.update(actor, flow.workflow.workflowId, { expectedRevision: 0, title, nodes, relations: [], publicPorts: [], ...(documentRoles ? { documentRoles } : {}) });
    const snapshot = f.workflows.freeze(actor, flow.workflow.workflowId, 1, title);
    const scope = f.service.getWorkingSet(actor, f.conversation.conversationId);
    const binding = await f.runtime.bindings.freeze(actor, snapshot.snapshotId, f.conversation.conversationId, scope.revision, [], title);
    await assert.rejects(f.runtime.submit(actor, { ...f.input, snapshotId: snapshot.snapshotId, bindingId: binding.bindingId, clientRequestId: title }), check);
  };
  await refused('unbound', [{ instanceId: 'design', kind: 'action', title: 'Design', ports: [] }], undefined, refusal('workflow_role_required', { instancePath: ['design'], scopePath: [] }));
  await refused('adapter', [{ instanceId: 'bridge', kind: 'adapter', title: 'Bridge', ports: [], documentRoleId: 'model' }], [role], refusal('workflow_node_executor_unavailable', { instancePath: ['bridge'] }));
  assert.equal(f.service.store.all('run').length, 0); assert.equal(f.submissions.length, 0); assert.equal(f.modelCalls(), 0);
});

test('a document role without an authorized candidate is refused with its role and scope path', async t => {
  const f = await fixture(t), flow = f.workflows.create(actor, f.project.projectId, 'GH role');
  f.workflows.update(actor, flow.workflow.workflowId, { expectedRevision: 0, title: 'GH role', documentRoles: [{ ...role, roleId: 'definition', title: 'Definition', targetKind: 'Grasshopper', scope: 'GhDocument' }], nodes: [{ instanceId: 'design', kind: 'action', title: 'Design', ports: [], documentRoleId: 'definition' }], relations: [], publicPorts: [] });
  const snapshot = f.workflows.freeze(actor, flow.workflow.workflowId, 1, 'gh-role');
  const scope = f.service.getWorkingSet(actor, f.conversation.conversationId);
  await assert.rejects(f.runtime.bindings.freeze(actor, snapshot.snapshotId, f.conversation.conversationId, scope.revision, [], 'gh-role'), refusal('workflow_binding_required', { roleId: 'definition', scopePath: [] }));
});

test('a published version freezes into the same snapshot shape and runs exactly that version', async t => {
  const f = await fixture(t), workflowId = f.workflow.workflow.workflowId;
  const published = f.workflows.publish(actor, workflowId, 1);
  const draft = f.workflows.read(actor, workflowId).draft;
  f.workflows.update(actor, workflowId, { expectedRevision: draft.revision, title: 'Edited after publishing', nodes: draft.nodes.map(node => ({ ...node, parameters: { height: 999 } })), relations: draft.relations, publicPorts: [], documentRoles: draft.documentRoles! });
  const login = f.service.auth.login('round2', 'round2-test-only');
  const headers = { Cookie: 'aimo_session=' + login.sessionId, Origin: 'http://127.0.0.1:3000', 'X-CSRF-Token': login.session.csrfToken, 'Content-Type': 'application/json' };
  const freeze = (version: number, clientRequestId: string) => fetch(`${f.base}/api/v1/design-workflows/${workflowId}/versions/${version}/snapshots`, { method: 'POST', headers, body: JSON.stringify({ clientRequestId }) });
  const response = await freeze(published.version, 'freeze-v1'); assert.equal(response.status, 200, await response.clone().text());
  const snapshot = await response.json() as any;
  assert.equal(snapshot.sourceVersion, 1); assert.equal(snapshot.sourceRevision, published.sourceRevision); assert.equal(snapshot.title, 'Two-step query');
  assert.deepEqual(snapshot.nodes, published.nodes);
  assert.deepEqual(await (await freeze(1, 'freeze-v1')).json(), snapshot, 'replay returns the same snapshot');
  assert.equal((await freeze(2, 'freeze-v1')).status, 400, 'an unpublished version is refused');
  const draftFreeze = f.workflows.freeze(actor, workflowId, draft.revision + 1, 'draft-after');
  assert.throws(() => f.workflows.freeze(actor, workflowId, draft.revision + 1, 'freeze-v1'), (error: unknown) => error instanceof CloudError && error.error.code === 'workflow_request_conflict');
  assert.throws(() => f.workflows.freezeVersion(actor, { workflowId, version: 1 }, 'draft-after'), (error: unknown) => error instanceof CloudError && error.error.code === 'workflow_request_conflict');
  assert.equal(draftFreeze.sourceVersion, undefined);
  const scope = f.service.getWorkingSet(actor, f.conversation.conversationId);
  const binding = await f.runtime.bindings.freeze(actor, snapshot.snapshotId, f.conversation.conversationId, scope.revision, [], 'bind-v1');
  const accepted = await f.runtime.submit(actor, { ...f.input, snapshotId: snapshot.snapshotId, bindingId: binding.bindingId, clientRequestId: 'run-v1' });
  assert.equal(accepted.snapshot.sourceVersion, 1);
  await eventually(() => f.service.getRun(actor, accepted.runId).run.phase === 'terminal', 'version run');
  assert.deepEqual(f.submissions.map(value => value.operationOrCode.kind === 'operation' ? value.operationOrCode.parameters.height : null), [10, 20], 'the published version runs, not the edited draft');
});

test('runs expose their frozen public inputs and a rerun defaults to them unless inputs are given explicitly', async t => {
  const f = await fixture(t), flow = f.workflows.create(actor, f.project.projectId, 'Parametric');
  f.workflows.update(actor, flow.workflow.workflowId, { expectedRevision: 0, title: 'Parametric', documentRoles: [role], nodes: [{ instanceId: 'shape', kind: 'action', title: 'Shape', ports: [{ portId: 'height', direction: 'input', schema: numberSchema, required: true }], documentRoleId: 'model' }], relations: [], publicPorts: [{ portId: 'height', title: 'Height', direction: 'input', schema: numberSchema, target: { nodeId: 'shape', portId: 'height' }, required: true }] });
  const snapshot = f.workflows.freeze(actor, flow.workflow.workflowId, 1, 'parametric');
  const scope = f.service.getWorkingSet(actor, f.conversation.conversationId);
  const binding = await f.runtime.bindings.freeze(actor, snapshot.snapshotId, f.conversation.conversationId, scope.revision, [], 'parametric');
  const input = { ...f.input, snapshotId: snapshot.snapshotId, bindingId: binding.bindingId, clientRequestId: 'parametric-run' };
  const inputs = [{ portId: 'height', schema: numberSchema, value: 12 }];
  await assert.rejects(f.runtime.submit(actor, { ...input, clientRequestId: 'missing' }), refusal('workflow_input_required', { instancePath: ['shape'], portId: 'height' }));
  const accepted = await f.runtime.submit(actor, input, { inputs });
  assert.deepEqual(accepted.inputs, inputs); assert.deepEqual(f.runtime.read(actor, accepted.runId).inputs, inputs);
  await eventually(() => f.service.getRun(actor, accepted.runId).run.phase === 'terminal', 'source run settles');
  const request = { ...input, sourceWorkflowRunId: accepted.runId, clientRequestId: 'rerun-defaults', fromInstancePaths: [['shape']] };
  const rerun = await f.runtime.rerun(actor, request);
  assert.deepEqual(f.runtime.read(actor, rerun.runId).inputs, inputs, 'omitted inputs default to the source run');
  assert.equal((await f.runtime.rerun(actor, request, { inputs })).runId, rerun.runId, 'explicitly re-sending the defaults is the same request');
  await eventually(() => f.service.getRun(actor, rerun.runId).run.phase === 'terminal', 'rerun settles');
  await assert.rejects(f.runtime.rerun(actor, { ...request, sourceWorkflowRunId: rerun.runId, clientRequestId: 'explicit-empty' }, { inputs: [] }), refusal('workflow_input_required', { instancePath: ['shape'], portId: 'height' }));
  const changed = await f.runtime.rerun(actor, { ...request, sourceWorkflowRunId: rerun.runId, clientRequestId: 'explicit' }, { inputs: [{ ...inputs[0]!, value: 15 }] });
  assert.deepEqual(changed.inputs, [{ ...inputs[0]!, value: 15 }]);
});

test('code-program workflow instances materialize different frozen values through the existing code lane', async t => {
  const f = await fixture(t, true), accepted = await f.runtime.submit(actor, f.input);
  await eventually(() => f.service.getRun(actor, accepted.runId).run.phase === 'terminal', 'code workflow');
  const run = f.service.getRun(actor, accepted.runId).run;
  assert.equal(run.outcome, 'succeeded', JSON.stringify(run.error));
  assert.deepEqual(f.submissions.map(value => value.operationOrCode.kind === 'code' ? readFileSync(f.service.artifacts.path(value.operationOrCode.codeArtifactRef), 'utf8') : 'wrong lane'), ['var height = 10d;', 'var height = 20d;']);
  assert.equal(f.modelCalls(), 0); assert.equal(f.service.store.all('prepared_design_module').length, 2);
});
