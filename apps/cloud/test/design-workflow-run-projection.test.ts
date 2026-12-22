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
import { digest, id, now, bytesHash } from '../src/store.js';

async function fixture(t: TestContext, code = false) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-workflow-run-'));
  let modelCalls = 0;
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: [account, { ...account, principalId: 'outsider', accountName: 'outsider' }], taskProgress: true, piFactory: { history: projectTranscript, open: async () => { modelCalls++; throw Error('A deterministic workflow must not open a model'); } } });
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
  workflows.update(actor, workflow.workflow.workflowId, { expectedRevision: 0, title: 'Two-step query', documentRoles: [{ roleId: 'model', title: 'Model', targetKind: 'Rhino', scope: 'RhinoDocument', use: code ? 'edit' : 'read', requiredOperations: [{ name: 'program_test', version: '1.0' }] }], nodes: ['second', 'first', 'independent'].map(instanceId => ({ instanceId, title: instanceId, kind: 'module', moduleRef: { moduleId: module.module.moduleId, version: 1 }, ports: [], parameters: { height: instanceId === 'first' ? 10 : 20 }, documentRoleId: 'model' })), relations: [{ relationId: 'order', kind: 'depends_on', source: { nodeId: 'first' }, target: { nodeId: 'second' } }, { relationId: 'navigate-independent', kind: 'navigates_to', source: { nodeId: 'first' }, target: { nodeId: 'independent' } }, { relationId: 'reference-independent', kind: 'references', source: { nodeId: 'second' }, target: { nodeId: 'independent' } }, { relationId: 'reference-back', kind: 'references', source: { nodeId: 'second' }, target: { nodeId: 'first' } }], publicPorts: [] });
  const snapshot = workflows.freeze(actor, workflow.workflow.workflowId, 1, 'freeze');
  const binding = await runtime.bindings.freeze(actor, snapshot.snapshotId, conversation.conversationId, scope.revision, [], 'bindings');
  const input = { snapshotId: snapshot.snapshotId, bindingId: binding.bindingId, boardId: project.defaultBoardId, expectedBoardRevision: 0, clientRequestId: 'run' };
  return { service, runtime, input, submissions, errors, workflows, workflow, project, conversation, base: `http://127.0.0.1:${address.port}`, modelCalls: () => modelCalls, hold: () => { held = true; }, release: () => { held = false; }, finish, send };
}


async function settled(t: TestContext) {
  const f = await fixture(t), accepted = await f.runtime.submit(actor, f.input);
  await eventually(() => f.service.getRun(actor, accepted.runId).run.phase === 'terminal', 'source workflow');
  return { ...f, accepted, request: { ...f.input, sourceWorkflowRunId: accepted.runId, clientRequestId: 'preview' } };
}

test('preview follows only executable downstream dependencies, keeps independent C and never mutates or dispatches', async t => {
  const f = await settled(t), before = structuredClone(f.service.store.require('design_workflow_run', f.accepted.runId));
  const preview = await f.runtime.previewRerun(actor, { ...f.request, fromInstancePaths: [['first']] });
  assert.deepEqual(preview.affectedInstancePaths, [['first'], ['second']]);
  assert.deepEqual(preview.nodes.find(node => node.instancePath[0] === 'second')?.reasons, ['upstream_changed']);
  const independent = preview.nodes.find(node => node.instancePath[0] === 'independent')!;
  assert.equal(independent.stale, false); assert.equal(independent.evidenceState, 'verified_history'); assert.equal(independent.reuse, 'history_only');
  assert.equal(f.service.store.all('run').length, 1); assert.equal(f.submissions.length, 3);
  assert.deepEqual(f.service.store.require('design_workflow_run', f.accepted.runId), before);
  assert.deepEqual((await f.runtime.previewRerun(actor, { ...f.request, fromInstancePaths: [['second']] })).affectedInstancePaths, [['second']]);
});

test('changed parameters freeze a new comparison without changing the source run or independent branch', async t => {
  const f = await settled(t), draft = f.workflows.read(actor, f.workflow.workflow.workflowId).draft;
  f.workflows.update(actor, draft.workflowId, { expectedRevision: draft.revision, title: draft.title, documentRoles: draft.documentRoles, nodes: draft.nodes.map(node => node.instanceId === 'first' ? { ...node, parameters: { height: 99 } } : node), relations: draft.relations, publicPorts: [] });
  const snapshot = f.workflows.freeze(actor, draft.workflowId, 2, 'changed');
  const scope = f.service.getWorkingSet(actor, f.conversation.conversationId);
  const binding = await f.runtime.bindings.freeze(actor, snapshot.snapshotId, f.conversation.conversationId, scope.revision, [], 'changed');
  const preview = await f.runtime.previewRerun(actor, { ...f.request, snapshotId: snapshot.snapshotId, bindingId: binding.bindingId });
  assert.deepEqual(preview.affectedInstancePaths, [['first'], ['second']]);
  assert.deepEqual(preview.nodes.find(node => node.instancePath[0] === 'first')?.reasons, ['definition_changed']);
  assert.equal(preview.comparedSnapshotId, snapshot.snapshotId);
  assert.equal(f.runtime.readProjection(actor, f.accepted.runId).nodes.some(node => node.stale), false);
});

test('continuous partial rerun retains exact original evidence and accepted invalidation without stale completed nodes', async t => {
  const f = await settled(t);
  const rerun = await f.runtime.rerun(actor, { ...f.request, fromInstancePaths: [['second']] });
  await eventually(() => f.service.getRun(actor, rerun.runId).run.phase === 'terminal', 'rerun');
  const result = f.runtime.readProjection(actor, rerun.runId);
  assert.deepEqual(result.affectedInstancePaths, [['second']]);
  assert.equal(result.nodes.length, 3); assert.ok(result.nodes.every(node => !node.stale && node.evidenceState === 'verified_history'));
  assert.deepEqual(result.nodes.find(node => node.instancePath[0] === 'first')?.sourceExecutionIds, f.runtime.readProjection(actor, f.accepted.runId).nodes.find(node => node.instancePath[0] === 'first')?.sourceExecutionIds);
});

test('unknown in either receipt prevents a success projection even alongside prior success', async t => {
  const f = await settled(t), record = f.service.store.all<any>('execution').find(value => f.runtime.read(actor, f.accepted.runId).nodeExecutions[0]!.executionIds.includes(value.submit.executionId))!;
  const unknown = structuredClone(record); unknown.submit.executionId = id(); unknown.snapshot.executionId = unknown.submit.executionId; unknown.result.snapshot.executionId = unknown.submit.executionId; unknown.result.snapshot.outcome = 'unknown'; f.service.store.put('execution', unknown.submit.executionId, unknown);
  const node = f.runtime.readProjection(actor, f.accepted.runId).nodes.find(value => value.instancePath[0] === 'first')!;
  assert.equal(node.evidenceState, 'reconciliation_required'); assert.equal(node.reuse, 'blocked'); assert.deepEqual(node.sourceExecutionIds, []);
});

test('conflicting router authority and missing module bytes do not project verified history', async t => {
  const f = await settled(t), record = f.service.store.all<any>('execution').find(value => f.runtime.read(actor, f.accepted.runId).nodeExecutions[0]!.executionIds.includes(value.submit.executionId))!;
  record.result.snapshot.routerRunId = id(); f.service.store.put('execution', record.submit.executionId, record);
  assert.equal(f.runtime.readProjection(actor, f.accepted.runId).nodes.find(value => value.instancePath[0] === 'first')?.evidenceState, 'unverified');
  const workflow = f.service.store.require<any>('design_workflow_run', f.accepted.runId);
  const module = f.runtime.modules.read(actor, workflow.instances[1].moduleRef);
  rmSync(f.service.artifacts.path(module.manifest.programRef!));
  assert.equal(f.runtime.readProjection(actor, f.accepted.runId).nodes.find(value => value.instancePath[0] === 'second')?.evidenceState, 'unavailable');
});

test('output projection checks real bytes, exact provenance and authorization before revealing hashes', async t => {
  const f = await settled(t), record = f.service.store.all<any>('execution').find(value => f.runtime.read(actor, f.accepted.runId).nodeExecutions[0]!.executionIds.includes(value.submit.executionId))!;
  const created = f.service.artifacts.createManaged(f.project.projectId, f.accepted.runId, 'result.json', '{}', 'json', 'application/json');
  const artifact = f.service.artifacts.authorize(actor, created);
  artifact.sourceExecutionId = record.submit.executionId;
  f.service.store.put('artifact', `${artifact.artifactId}:${artifact.version}`, artifact);
  const ref = { artifactId: artifact.artifactId, version: artifact.version };
  record.result.report.dataArtifactRef = ref; f.service.store.put('execution', record.submit.executionId, record);
  const node = () => f.runtime.readProjection(actor, f.accepted.runId).nodes.find(value => value.instancePath[0] === 'first')!;
  assert.deepEqual(node().artifacts, [{ artifactRef: ref, contentHash: artifact.contentHash, sourceRunId: f.accepted.runId, sourceExecutionId: record.submit.executionId }]);
  artifact.sourceExecutionId = id(); f.service.store.put('artifact', `${artifact.artifactId}:${artifact.version}`, artifact);
  assert.equal(node().evidenceState, 'unavailable'); assert.deepEqual(node().artifacts, []);
  artifact.sourceExecutionId = record.submit.executionId; artifact.contentHash = '0'.repeat(64); f.service.store.put('artifact', `${artifact.artifactId}:${artifact.version}`, artifact);
  assert.equal(node().evidenceState, 'unavailable'); assert.deepEqual(node().artifacts, []);
  const outsider = { kind: 'user', principalId: 'outsider' } as const;
  assert.throws(() => f.runtime.readProjection(outsider, f.accepted.runId));
  await assert.rejects(f.runtime.previewRerun(outsider, f.request));
});


test('real HTTP projection and preview enforce session, CSRF and project access without dispatch', async t => {
  const f = await settled(t), login = f.service.auth.login('round2', 'round2-test-only'), outsider = f.service.auth.login('outsider', 'round2-test-only');
  const headers = (session: typeof login) => ({ Cookie: 'aimo_session=' + session.sessionId, Origin: 'http://127.0.0.1:3000', 'X-CSRF-Token': session.session.csrfToken, 'Content-Type': 'application/json' });
  const getPath = f.base + '/api/v1/design-workflow-runs/' + f.accepted.runId + '/projection';
  const postPath = f.base + '/api/v1/design-workflow-runs/rerun/preview';
  const body = JSON.stringify({ ...f.request, fromInstancePaths: [['first']] });
  const get = await fetch(getPath, { headers: headers(login) }); assert.equal(get.status, 200);
  const read = assertContract<any>('DesignWorkflowRunProjection', await get.json()); assert.equal(read.mode, 'accepted'); assert.equal(read.nodes.length, 3);
  const preview = await fetch(postPath, { method: 'POST', headers: headers(login), body }); assert.equal(preview.status, 200);
  assert.equal((await preview.json()).mode, 'preview');
  assert.equal((await fetch(getPath)).status, 401);
  const badCsrf = await fetch(postPath, { method: 'POST', headers: { ...headers(login), 'X-CSRF-Token': '' }, body }); assert.equal(badCsrf.status, 403); assert.equal((await badCsrf.json() as any).code, 'csrf_invalid');
  for (const request of [() => fetch(getPath, { headers: headers(outsider) }), () => fetch(postPath, { method: 'POST', headers: headers(outsider), body })]) {
    const denied = await request(); assert.equal(denied.status, 403); assert.equal((await denied.json() as any).code, 'project_forbidden');
  }
  const extra = await fetch(postPath, { method: 'POST', headers: headers(login), body: JSON.stringify({ ...f.request, bypass: true }) }); assert.equal(extra.status, 400);
  assert.equal(f.service.store.all('run').length, 1); assert.equal(f.submissions.length, 3); assert.equal(f.modelCalls(), 0);
  const sourceTask = f.service.store.require<any>('design_workflow_task_projection', f.accepted.runId).supervisorId;
  const rerun = await fetch(postPath.replace('/preview', ''), { method: 'POST', headers: headers(login), body });
  assert.equal(rerun.status, 200);
  const accepted = await rerun.json() as { runId: string };
  await eventually(() => f.service.getRun(actor, accepted.runId).run.phase === 'terminal', 'HTTP rerun');
  assert.notEqual(f.service.store.require<any>('design_workflow_task_projection', accepted.runId).supervisorId, sourceTask);
  assert.equal(f.service.getRun(actor, accepted.runId).run.outcome, 'succeeded');
});
