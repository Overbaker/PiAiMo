// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import { captureNativeSnapshot } from './native-snapshot-fixture.js';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Artifacts } from '../src/artifacts.js';
import { AiMoSessionService } from '../src/sessions.js';
import { CloudHttp } from '../src/http.js';
import { credentialHash } from '../src/auth.js';
import { bytesHash, fail } from '../src/store.js';
import { canonicalJson } from '@aimo/contracts';

async function fixture(t: TestContext, enabled = true) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-design-http-'));
  const service = new AiMoSessionService({ dataDirectory: directory, initialize: true, publicUrl: 'http://127.0.0.1:3000', accounts: ['owner', 'outsider'].map(name => ({ principalId: name, accountName: name, displayName: name, credentialHash: credentialHash('test-only') })), piFactory: { history: () => [], open: async () => { throw new Error('Saving workflow assets must not call a model.'); } } });
  const http = new CloudHttp(service, { publicUrl: 'http://127.0.0.1:3000', designWorkflows: enabled });
  t.after(async () => { await http.close(); rmSync(directory, { recursive: true, force: true }); });
  const login = service.auth.login('owner', 'test-only'), cookie = 'aimo_session=' + login.sessionId;
  const actor = service.auth.authenticate(cookie, undefined);
  const project = service.createProject(actor, 'Design assets');
  const outsiderLogin = service.auth.login('outsider', 'test-only');
  const outsider = 'aimo_session=' + outsiderLogin.sessionId, outsiderCsrf = outsiderLogin.session.csrfToken;
  await http.listen(0);
  const address = http.server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const request = (path: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) => fetch(base + '/api/v1/' + path, { method, headers: { Cookie: cookie, Origin: 'http://127.0.0.1:3000', 'X-CSRF-Token': login.session.csrfToken, 'Content-Type': 'application/json', ...extra }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { service, project, request, base, outsider, outsiderCsrf, actor, http };
}

test('partial workflow rerun HTTP delegates exact frozen inputs and preserves admission refusals', async t => {
  const { service, project, request, base, outsider, outsiderCsrf, http } = await fixture(t);
  const created = await (await request(`projects/${project.projectId}/design-workflows`, 'POST', { title: 'Rerun workflow', clientRequestId: 'create-rerun' })).json() as any;
  const snapshot = await (await request(`design-workflows/${created.workflow.workflowId}/snapshots`, 'POST', { expectedRevision: 0, clientRequestId: 'snapshot-rerun' })).json() as any;
  const accepted = {
    workflowRunId: 'rerun-http-result', projectId: project.projectId, runId: 'rerun-http-result', snapshot,
    inputRefs: [], bindings: [], nodeExecutions: [], createdAt: '2026-09-22T00:00:00Z',
  };
  const receipts = new Map<string, string>();
  const calls: Array<{ principalId: string; input: Record<string, unknown> }> = [];
  const path = 'design-workflow-runs/rerun';
  const body = { sourceWorkflowRunId: 'source-run', snapshotId: snapshot.snapshotId, bindingId: 'binding', boardId: project.defaultBoardId, expectedBoardRevision: 0, clientRequestId: 'rerun-http', fromInstancePaths: [['second']] };
  service.store.put('run', body.sourceWorkflowRunId, { projectId: project.projectId, principalId: 'owner', run: { runId: body.sourceWorkflowRunId } });
  assert.equal((await fetch(`${base}/api/v1/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status, 401);
  assert.equal((await request(path, 'POST', body, { 'X-CSRF-Token': '' })).status, 403);
  const outsiderResponse = await request(path, 'POST', body, { Cookie: outsider, 'X-CSRF-Token': outsiderCsrf });
  assert.equal(outsiderResponse.status, 403);
  assert.equal((await outsiderResponse.json() as any).code, 'project_forbidden');
  http.designWorkflows.runs.rerun = async (requestActor, input) => {
    service.project(requestActor, project.projectId);
    calls.push({ principalId: requestActor.principalId, input: structuredClone(input) as unknown as Record<string, unknown> });
    const selected = input.fromInstancePaths?.[0]?.at(-1);
    if (selected === 'unknown') fail(409, 'workflow_rerun_reconciliation_required', 'execution', 'Reconcile unknown effects before rerunning this branch.');
    if (selected === 'boundary') fail(409, 'workflow_rerun_dependency_unverified', 'execution', 'A retained upstream dependency has no authoritative successful evidence.');
    const identity = canonicalJson(input), prior = receipts.get(input.clientRequestId);
    if (prior && prior !== identity) fail(409, 'workflow_request_conflict', 'conflict', 'Request identity already accepted another partial rerun.');
    receipts.set(input.clientRequestId, identity);
    return structuredClone(accepted);
  };
  assert.equal(calls.length, 0, 'authentication failures and the real cross-project domain rejection do not reach successful admission');
  const first = await request(path, 'POST', body); assert.equal(first.status, 200, await first.clone().text());
  assert.deepEqual(await first.json(), accepted);
  assert.deepEqual(await (await request(path, 'POST', body)).json(), accepted);
  assert.deepEqual(calls[0], { principalId: 'owner', input: body });
  assert.equal((await request(path, 'POST', { ...body, fromInstancePaths: [['first']] })).status, 409);
  const unknown = await request(path, 'POST', { ...body, clientRequestId: 'unknown-request', fromInstancePaths: [['unknown']] });
  assert.equal(unknown.status, 409); assert.equal((await unknown.json() as any).code, 'workflow_rerun_reconciliation_required');
  const boundary = await request(path, 'POST', { ...body, clientRequestId: 'boundary-request', fromInstancePaths: [['boundary']] });
  assert.equal(boundary.status, 409); assert.equal((await boundary.json() as any).code, 'workflow_rerun_dependency_unverified');
  assert.equal((await request(path, 'POST', { ...body, clientRequestId: 'forged-request', privileged: true })).status, 400);
});

test('typed asset API creates, edits, publishes, freezes and reads exact history without dispatch', async t => {
  const { service, project, request } = await fixture(t);
  const created = await request(`projects/${project.projectId}/design-workflows`, 'POST', { title: 'Facade', clientRequestId: 'create-one' });
  assert.equal(created.status, 200); const initial = await created.json() as any;
  const id = initial.workflow.workflowId;
  const replay = await request(`projects/${project.projectId}/design-workflows`, 'POST', { title: 'Facade', clientRequestId: 'create-one' });
  assert.equal((await replay.json() as any).workflow.workflowId, id);
  const changed = await request(`design-workflows/${id}`, 'PATCH', { expectedRevision: 0, title: 'Facade A', nodes: [], relations: [], publicPorts: [] });
  assert.equal(changed.status, 200); assert.equal((await changed.json() as any).revision, 1);
  const published = await request(`design-workflows/${id}/versions`, 'POST', { expectedRevision: 1 });
  assert.equal(published.status, 200); const version = await published.json();
  const original = await request(`design-workflows/${id}/versions/1`); assert.deepEqual(await original.json(), version);
  const freeze = await request(`design-workflows/${id}/snapshots`, 'POST', { expectedRevision: 1, clientRequestId: 'freeze-one' });
  assert.equal(freeze.status, 200); const frozen = await freeze.json();
  await request(`design-workflows/${id}`, 'PATCH', { expectedRevision: 1, title: 'Next', nodes: [], relations: [], publicPorts: [] });
  const retried = await request(`design-workflows/${id}/snapshots`, 'POST', { expectedRevision: 1, clientRequestId: 'freeze-one' });
  assert.deepEqual(await retried.json(), frozen);
  const events = await request(`projects/${project.projectId}/design-workflow-events?after=0`);
  assert.equal(events.status, 200); assert.equal((await events.json() as any).events.length, 5);
  assert.equal(service.store.all('run').length, 0); assert.equal(service.store.all('execution').length, 0);
});

test('binding API awaits atomic preparation and enforces session, CSRF and project scope', async t => {
  const { service, actor, project, request, outsider } = await fixture(t);
  const conversation = service.createConversation(actor, project.projectId, { title: 'Scope' });
  const created = await (await request(`projects/${project.projectId}/design-workflows`, 'POST', { title: 'Unbound', clientRequestId: 'create' })).json() as any;
  const snapshot = await (await request(`design-workflows/${created.workflow.workflowId}/snapshots`, 'POST', { expectedRevision: 0, clientRequestId: 'snapshot' })).json() as any;
  const path = `design-workflow-snapshots/${snapshot.snapshotId}/bindings`;
  const body = { conversationId: conversation.conversationId, expectedWorkingSetRevision: 0, clientRequestId: 'binding', selections: [] };
  assert.equal((await request(path, 'POST', body, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await request(path, 'POST', body, { Cookie: outsider })).status, 403);
  const response = await request(path, 'POST', body); assert.equal(response.status, 200);
  const binding = await response.json() as any;
  assert.deepEqual(binding.bindings, []); assert.equal(binding.snapshotId, snapshot.snapshotId);
  assert.deepEqual(await (await request(path, 'POST', body)).json(), binding);
  assert.equal(service.store.all('design_binding_snapshot').length, 1);
  assert.equal(service.store.all('run').length, 0);
});

test('asset API rejects forgery, stale edits, missing CSRF and unauthorized project reads', async t => {
  const { project, request, base, outsider } = await fixture(t);
  const path = `projects/${project.projectId}/design-workflows`;
  assert.equal((await fetch(`${base}/api/v1/${path}`)).status, 401);
  assert.equal((await request(path, 'GET', undefined, { Cookie: outsider })).status, 403);
  assert.equal((await request(path, 'POST', { title: 'Hidden' }, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await request(path, 'POST', { title: 'Hidden', privileged: true })).status, 400);
  const created = await request(path, 'POST', { title: 'Private workflow' });
  const id = (await created.json() as any).workflow.workflowId;
  const denied = await request(`design-workflows/${id}`, 'GET', undefined, { Cookie: outsider });
  assert.equal(denied.status, 403); assert.ok(!(await denied.text()).includes('Private workflow'));
  const bad = await request(`design-workflows/${id}`, 'PATCH', { expectedRevision: 0, title: 'Wrong', nodes: [], relations: [{ relationId: 'forged', kind: 'fake-kind', source: { nodeId: 'x' }, target: { nodeId: 'x' } }], publicPorts: [] });
  assert.equal(bad.status, 400);
  const stale = await request(`design-workflows/${id}`, 'PATCH', { expectedRevision: 42, title: 'Stale', nodes: [], relations: [], publicPorts: [] });
  assert.equal(stale.status, 409);
  assert.equal((await request(`design-workflows/${id}/versions/0`)).status, 400);
  assert.equal((await request(`projects/${project.projectId}/design-workflow-events?after=1&after=2`)).status, 400);
  const forgedEdge = await request(`projects/${project.projectId}/design-relations`, 'POST', { kind: 'derived_from', sourceResourceId: 'x', targetResourceId: 'y' });
  assert.equal(forgedEdge.status, 400);
});

test('new asset API is disabled by default and preserves original project routes', async t => {
  const { project, request, service } = await fixture(t, false);
  assert.equal((await request(`projects/${project.projectId}`)).status, 200);
  const response = await request(`projects/${project.projectId}/design-workflows`);
  assert.equal(response.status, 503); assert.equal((await response.json() as any).code, 'design_workflows_disabled');
  const native = await request('design-modules/missing/native-returns', 'POST', { clientRequestId: 'disabled-native', expectedRevision: 0, sourceVersion: 1, executionId: 'execution', snapshotRef: { artifactId: 'snapshot', version: 1 } });
  assert.equal(native.status, 503);
  assert.equal(service.store.all('design_workflow').length, 0);
});

test('resource metadata rename, copy and trash preserve immutable content and restore idempotently', async t => {
  const { service, actor, project, request, base, outsider } = await fixture(t);
  const bytes = Buffer.from('immutable-design-bytes');
  const ticket = await (await request(`projects/${project.projectId}/uploads`, 'POST', { name: 'Scheme.3dm', kind: 'model', mediaType: 'application/octet-stream', purpose: 'reference', size: bytes.length, parentRefs: [] })).json() as any;
  assert.equal((await fetch(base + new URL(ticket.uploadUrl, base).pathname, { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.uploadToken, 'Content-Type': 'application/octet-stream' }, body: bytes })).status, 200);
  const completed = await (await request(`uploads/${ticket.uploadId}/complete`, 'POST', { size: bytes.length, contentHash: bytesHash(bytes) })).json() as any;
  const ref = completed.artifactRef, original = service.artifacts.get(ref), originalBytes = Buffer.from(bytes);
  const createdResponse = await request(`projects/${project.projectId}/design-resources`, 'POST', { kind: 'artifact', title: '方案 A', artifactRef: ref });
  assert.equal(createdResponse.status, 200); const created = await createdResponse.json() as any;
  const renamed = await (await request(`design-resources/${created.resourceId}`, 'PATCH', { clientRequestId: 'rename', expectedRevision: 0, action: 'rename', title: '方案 B' })).json() as any;
  assert.equal(renamed.title, '方案 B'); assert.deepEqual(renamed.artifactRef, ref); assert.equal(renamed.revision, 1);
  const copiedResponse = await request(`design-resources/${created.resourceId}/copies`, 'POST', { clientRequestId: 'copy', expectedRevision: 1, title: '方案 B 副本' });
  assert.equal(copiedResponse.status, 200); const copied = await copiedResponse.json() as any;
  assert.equal(copied.sourceResourceId, created.resourceId); assert.deepEqual(copied.artifactRef, ref); assert.notEqual(copied.resourceId, created.resourceId);
  assert.deepEqual(await (await request(`design-resources/${created.resourceId}/copies`, 'POST', { clientRequestId: 'copy', expectedRevision: 1, title: '方案 B 副本' })).json(), copied);
  const trashed = await (await request(`design-resources/${created.resourceId}`, 'PATCH', { clientRequestId: 'trash', expectedRevision: 1, action: 'trash' })).json() as any;
  assert.ok(trashed.trashedAt); assert.deepEqual(trashed.artifactRef, ref);
  const restored = await (await request(`design-resources/${created.resourceId}`, 'PATCH', { clientRequestId: 'restore', expectedRevision: 2, action: 'restore' })).json() as any;
  assert.equal(restored.trashedAt, undefined); assert.ok(restored.restoredAt); assert.equal(restored.revision, 3);
  const repeated = await (await request(`design-resources/${created.resourceId}`, 'PATCH', { clientRequestId: 'restore-again', expectedRevision: 2, action: 'restore' })).json() as any;
  assert.deepEqual(repeated, restored);
  assert.equal(service.artifacts.get(ref).contentHash, original.contentHash); assert.deepEqual(readFileSync(service.artifacts.path(ref)), originalBytes);
  const graph = await (await request(`projects/${project.projectId}/design-resources`)).json() as any;
  assert.equal(graph.resources.filter((value: { resourceId: string }) => [created.resourceId, copied.resourceId].includes(value.resourceId)).length, 2);
  assert.equal((await request(`design-resources/${created.resourceId}`, 'PATCH', { clientRequestId: 'outsider', expectedRevision: 3, action: 'trash' }, { Cookie: outsider })).status, 403);
  const foreign = service.createProject(actor, 'Foreign');
  assert.equal((await request(`projects/${foreign.projectId}/design-resources`, 'POST', { kind: 'artifact', title: '非法跨项目副本', artifactRef: ref })).status, 403);
  assert.equal(service.artifacts.get(ref).name, 'Scheme.3dm');
});

test('module versions, root navigation and template copies use the published HTTP contracts', async t => {
  const { service, project, request, base } = await fixture(t);
  const bytes = Buffer.from('public class Module {}');
  const ticketResponse = await request(`projects/${project.projectId}/uploads`, 'POST', { name: 'Module.cs', kind: 'code', mediaType: 'text/plain', purpose: 'reference', size: bytes.length, parentRefs: [] });
  assert.equal(ticketResponse.status, 201); const ticket = await ticketResponse.json() as any;
  const upload = await fetch(base + new URL(ticket.uploadUrl, base).pathname, { method: 'PUT', headers: { Authorization: 'Bearer ' + ticket.uploadToken, 'Content-Type': 'application/octet-stream' }, body: bytes });
  assert.equal(upload.status, 200);
  const completed = await request(`uploads/${ticket.uploadId}/complete`, 'POST', { size: bytes.length, contentHash: bytesHash(bytes) });
  assert.equal(completed.status, 200); const source = (await completed.json() as any).artifactRef;
  const manifest = { kind: 'code_package', title: 'Shared module', entry: 'Module.cs', files: [{ path: 'Module.cs', artifactRef: source }], ports: [], environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [] }, effects: 'writes_host' };
  const created = await request(`projects/${project.projectId}/design-modules`, 'POST', { manifest });
  assert.equal(created.status, 200); const module = await created.json() as any;
  const exact = await request(`design-modules/${module.module.moduleId}/versions/1`); assert.equal(exact.status, 200);
  assert.deepEqual(await exact.json(), module.version);
  const availability = await request(`design-modules/${module.module.moduleId}/versions/1/availability`);
  assert.equal(availability.status, 200); assert.equal((await availability.json() as any).runnable, false);
  const link = await request('design-resource-links/resolve', 'POST', { projectId: project.projectId, boardId: project.defaultBoardId });
  assert.equal(link.status, 200); assert.equal((await link.json() as any).kind, 'board');
  const workflowResponse = await request(`projects/${project.projectId}/design-workflows`, 'POST', { title: 'Template' });
  const workflow = await workflowResponse.json() as any;
  await request(`design-workflows/${workflow.workflow.workflowId}/versions`, 'POST', { expectedRevision: 0 });
  const copied = await request(`design-workflows/${workflow.workflow.workflowId}/copy`, 'POST', { targetProjectId: project.projectId, title: 'Copy', sourceVersion: 1, moduleMappings: [], resourceMappings: [], workflowMappings: [] });
  assert.equal(copied.status, 200);
  assert.notEqual((await copied.json() as any).workflow.workflowId, workflow.workflow.workflowId);
  assert.equal(service.store.all('execution').length, 0);
});


test('native return HTTP enforces session, CSRF, strict input and project access before version publication', async t => {
  const { service, actor, project, request, base, outsider } = await fixture(t);
  // Seed historical host evidence without emitting live task-progress events.
  const capturedArtifacts = new Artifacts(service.store, service.auth, base, () => {});
  const baseline = await captureNativeSnapshot(service.store, capturedArtifacts, { project: project.projectId });
  const createBody = { clientRequestId: 'create-native-http', title: 'Private native module', executionId: baseline.executionId, snapshotRef: baseline.ref };
  const creation = await request(`projects/${project.projectId}/native-modules`, 'POST', createBody);
  assert.equal(creation.status, 200); const initial = await creation.json() as any;
  assert.deepEqual(await (await request(`projects/${project.projectId}/native-modules`, 'POST', createBody)).json(), initial);
  assert.equal((await request(`projects/${project.projectId}/native-modules`, 'POST', createBody, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await request(`projects/${project.projectId}/native-modules`, 'POST', createBody, { Cookie: outsider })).status, 403);
  const returned = await captureNativeSnapshot(service.store, capturedArtifacts, { project: project.projectId });
  const originPath = `design-modules/${initial.module.moduleId}/versions/1/native-origin`;
  const source = await request(originPath); assert.equal(source.status, 200);
  assert.deepEqual((await source.json() as any).snapshotRef, baseline.ref);
  const hidden = await request(originPath, 'GET', undefined, { Cookie: outsider }); assert.equal(hidden.status, 403);
  assert.ok(!(await hidden.text()).includes('Private native module'));
  const path = `design-modules/${initial.module.moduleId}/native-returns`;
  const body = { clientRequestId: 'native-http', expectedRevision: 0, sourceVersion: 1, executionId: returned.executionId, snapshotRef: returned.ref };
  assert.equal((await fetch(`${base}/api/v1/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status, 401);
  assert.equal((await request(path, 'POST', body, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await request(path, 'POST', body, { Cookie: outsider })).status, 403);
  assert.equal((await request(path, 'POST', { ...body, verification: 'verified' })).status, 400);
  const accepted = await request(path, 'POST', body); assert.equal(accepted.status, 200, await accepted.clone().text());
  const receipt = await accepted.json() as any;
  assert.equal(receipt.version.version, 2); assert.equal(receipt.verification, 'source_only');
  assert.deepEqual(await (await request(path, 'POST', body)).json(), receipt);
  const old = await request(`design-modules/${initial.module.moduleId}/versions/1`); assert.deepEqual(await old.json(), initial.version);
  assert.equal((await request(path, 'POST', { ...body, clientRequestId: 'stale-native' })).status, 409);
  assert.equal(service.store.all('design_native_module_return').length, 1);
  assert.equal(service.store.all('execution').length, 2); // Only the two seeded exports; publication did not dispatch.
});

test('resource relation deletion enforces owner, revision and project authorization', async t => {
  const { service, project, request, outsider } = await fixture(t);
  for (const id of ['source-resource', 'target-resource']) assert.equal((await request(`projects/${project.projectId}/design-resources`, 'POST', { resourceId: id, kind: 'artifact', title: id })).status, 200);
  const created = await request(`projects/${project.projectId}/design-relations`, 'POST', { relationId: 'user-reference', kind: 'references', sourceResourceId: 'source-resource', targetResourceId: 'target-resource' });
  assert.equal(created.status, 200); const relation = await created.json() as any;
  const path = `projects/${project.projectId}/design-relations/remove`, body = { relationId: relation.relationId, expectedRevision: relation.revision };
  assert.equal((await request(path, 'POST', body, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await request(path, 'POST', body, { Cookie: outsider })).status, 403);
  assert.equal((await request(path, 'POST', { ...body, expectedRevision: 99 })).status, 409);
  service.store.put('design_graph_relation', 'ledger-edge', { ...relation, relationId: 'ledger-edge', owner: 'ledger', kind: 'derived_from', evidenceRef: 'execution' });
  assert.equal((await request(path, 'POST', { relationId: 'ledger-edge', expectedRevision: 0 })).status, 403);
  const removed = await request(path, 'POST', body); assert.equal(removed.status, 200);
  const graph = await removed.json() as any; assert.equal(graph.relations.some((value: any) => value.relationId === 'user-reference'), false);
  assert.equal(graph.relations.some((value: any) => value.relationId === 'ledger-edge'), true);
  assert.equal(service.store.all('execution').length, 0);
});
