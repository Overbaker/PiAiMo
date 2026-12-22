// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertContract, executionDigest } from '@aimo/contracts';
import type { ArtifactRef, DesignNativeModuleReturn, ExecutionResult, ExecutionSnapshot, ExecutionSubmit, TargetAddress } from '@aimo/contracts';
import type { Actor } from '../src/auth.js';
import { Auth } from '../src/auth.js';
import { Artifacts } from '../src/artifacts.js';
import { CloudError, Store } from '../src/store.js';
import { DesignModules } from '../src/design-workflows/modules.js';
import { DesignWorkflows } from '../src/design-workflows/service.js';
import { recordKey } from '../src/design-workflows/inputs.js';
import { NativeModuleReturns } from '../src/design-workflows/native-module-returns.js';
import type { ExecutionRecord } from '../src/records.js';

const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
const target: TargetAddress = { kind: 'host_selector', deviceId: 'device', hostInstanceId: '11111111-1111-4111-8111-111111111111', targetKind: 'Grasshopper', scope: 'GhDocument', documentId: '22222222-2222-4222-8222-222222222222', targetGeneration: 3 };

async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-native-return-'));
  const store = new Store(directory, true);
  const stores = [store];
  const auth = new Auth(store, ['owner', 'peer'].map(principalId => ({ principalId, accountName: principalId, displayName: principalId, projectIds: ['project', 'other'], google: { subject: principalId } })));
  const artifacts = new Artifacts(store, auth, 'http://localhost', () => {});
  const modules = new DesignModules(store, (user, project) => auth.authorize(user, project), artifacts);
  const returns = new NativeModuleReturns(store, modules, artifacts);
  const workflows = new DesignWorkflows(store, (user, project) => auth.authorize(user, project), modules);
  t.after(() => { for (const opened of stores) opened.close(); rmSync(directory, { recursive: true, force: true }); });
  // Simulated host receipts exercise cloud provenance; these bytes are not a native GH acceptance fixture.
  const capture = async (options: { target?: TargetAddress; generation?: number; project?: string; owner?: string } = {}) => {
    const executionId = randomUUID(), runId = randomUUID(), routerRunId = randomUUID(), projectId = options.project ?? 'project', sourceTarget = options.target ?? target;
    const base = { executionId, runId, conversationId: randomUUID(), agentId: 'agent', deadlineUtc: new Date(Date.now() + 60000).toISOString(), projectId, target: sourceTarget, operationOrCode: { kind: 'operation' as const, name: 'gh_export_snapshot', version: '1.0.0', expectedGeneration: options.generation ?? 3, parameters: { Path: 'aimo-managed-output' } }, inputBindings: [], managedOutput: { name: 'definition.gh' } };
    const submit = assertContract<ExecutionSubmit>('ExecutionSubmit', { ...base, requestDigest: await executionDigest(base) });
    const bind = (ref: ArtifactRef) => { const a = artifacts.get(ref); store.put('artifact', `${ref.artifactId}:${ref.version}`, { ...a, sourceExecutionId: executionId }); return ref; };
    const ref = bind(artifacts.createManaged(projectId, runId, 'definition.gh', `simulated-native-${executionId}`, 'model', 'application/octet-stream'));
    const a = artifacts.get(ref);
    const dataRef = bind(artifacts.createManaged(projectId, runId, 'receipt.json', JSON.stringify({ DocumentId: (sourceTarget as typeof target).kind === 'host_selector' && 'documentId' in sourceTarget ? sourceTarget.documentId : '', SourceModified: true, SourceEnabled: false, ObjectCount: 3, Format: 'gh', ByteLength: a.size, ContentHash: a.contentHash }), 'json', 'application/json'));
    const snapshot = assertContract<ExecutionSnapshot>('ExecutionSnapshot', { executionId, routerRunId, revision: 2, dispatchState: 'terminal', cancelState: 'none', outcome: 'succeeded', resultCompleteness: 'complete', targetObservation: { state: 'available', observedAt: new Date().toISOString() }, artifactRefs: [ref, dataRef] });
    const result = assertContract<ExecutionResult>('ExecutionResult', { snapshot, sourceEvidence: 'router_response', report: { success: true, status: 'succeeded', code: '', summary: 'Simulated native snapshot', compilation: { phase: 'None', succeeded: false, diagnostics: [] }, effects: null, target: null, warnings: [], dataArtifactRef: dataRef } });
    store.put('run', runId, { projectId, principalId: options.owner ?? 'owner', run: { runId } });
    store.put('execution', executionId, { submit, snapshot, result, sent: true, cancelRequested: false, toolCallId: 'test', toolDigest: submit.requestDigest } satisfies ExecutionRecord);
    return { executionId, ref, dataRef, runId };
  };
  const baseline = await capture();
  const initial = modules.create(actor, 'project', { kind: 'gh_definition', title: 'Native module', entry: 'definition.gh', files: [{ path: 'definition.gh', artifactRef: baseline.ref }], ports: [], environment: { runtime: 'rhino', runtimeVersion: '8', plugins: [] }, effects: 'read_only' });
  const returned = await capture();
  const request: DesignNativeModuleReturn = { clientRequestId: 'return-one', expectedRevision: 0, sourceVersion: 1, executionId: returned.executionId, snapshotRef: returned.ref };
  return { directory, stores, store, auth, artifacts, modules, returns, workflows, capture, baseline, initial, returned, request };
}

test('native return publishes an immutable version once without upgrading existing workflow references', async t => {
  const f = await fixture(t), id = f.initial.module.moduleId;
  const flow = f.workflows.create(actor, 'project', 'Existing workflow');
  f.workflows.update(actor, flow.workflow.workflowId, { expectedRevision: 0, title: flow.workflow.title, nodes: [{ instanceId: 'native', kind: 'module', title: 'Native', moduleRef: { moduleId: id, version: 1 }, ports: [] }], relations: [], publicPorts: [] });
  const beforeExecutions = f.store.all('execution').length;
  const receipt = f.returns.publish(actor, id, f.request);
  assert.equal(receipt.verification, 'source_only'); assert.equal(receipt.version.version, 2);
  assert.equal(receipt.version.manifest.effects, 'unknown'); assert.deepEqual(receipt.version.manifest.files[0]!.artifactRef, f.returned.ref);
  assert.deepEqual(f.modules.read(actor, { moduleId: id, version: 1 }), f.initial.version);
  assert.equal(f.workflows.read(actor, flow.workflow.workflowId).draft.nodes[0]!.moduleRef!.version, 1);
  assert.equal(f.modules.availability(actor, { moduleId: id, version: 2 }).runnable, false);
  f.modules.update(actor, id, 1, { ...receipt.version.manifest, title: 'Later edit' });
  assert.deepEqual(f.returns.publish(actor, id, f.request), receipt);
  assert.deepEqual(f.modules.latest(actor, id).module.versions, [1, 2, 3]);
  assert.equal(f.store.all('execution').length, beforeExecutions);
  assert.throws(() => f.returns.publish(actor, id, { ...f.request, sourceVersion: 2 }), denied('native_return_request_conflict'));
  f.auth.accounts[0]!.projectIds = [];
  assert.throws(() => f.returns.publish(actor, id, f.request), denied('project_forbidden'));
});

test('native return rejects changed cloud baselines and different document lifetimes without discarding sources', async t => {
  const f = await fixture(t), id = f.initial.module.moduleId;
  assert.throws(() => f.returns.publish(actor, id, { ...f.request, expectedRevision: 1 }), denied('native_return_stale'));
  const other = await f.capture({ target: { ...target, documentId: randomUUID() } });
  assert.throws(() => f.returns.publish(actor, id, { ...f.request, executionId: other.executionId, snapshotRef: other.ref }), denied('native_return_target_changed'));
  const reopened = await f.capture({ target: { ...target, targetGeneration: 4 }, generation: 4 });
  assert.throws(() => f.returns.publish(actor, id, { ...f.request, executionId: reopened.executionId, snapshotRef: reopened.ref }), denied('native_return_target_changed'));
  assert.deepEqual(f.modules.latest(actor, id), f.initial);
  assert.equal(f.artifacts.get(f.returned.ref).availability, 'available'); assert.equal(f.store.all('design_native_module_return').length, 0);
});

test('native return requires source execution ownership and project identity', async t => {
  const f = await fixture(t), id = f.initial.module.moduleId;
  const peer = await f.capture({ owner: 'peer' });
  assert.throws(() => f.returns.publish(actor, id, { ...f.request, executionId: peer.executionId, snapshotRef: peer.ref }), denied('native_return_owner_required'));
  const foreign = await f.capture({ project: 'other' });
  assert.throws(() => f.returns.publish(actor, id, { ...f.request, executionId: foreign.executionId, snapshotRef: foreign.ref }), denied('native_snapshot_source_invalid'));
  assert.throws(() => f.returns.publish(actor, id, { ...f.request, executionId: f.baseline.executionId }), denied('native_snapshot_source_invalid'));
  assert.equal(f.modules.latest(actor, id).module.revision, 0);
});

for (const change of ['pending', 'unresolved', 'missing-output', 'wrong-operation', 'unbound-generation'] as const) test(`native return rejects ${change} execution evidence`, async t => {
  const f = await fixture(t), row = f.store.require<ExecutionRecord>('execution', f.returned.executionId);
  if (change === 'pending') row.snapshot.resultCompleteness = 'incomplete';
  if (change === 'unresolved') row.result!.sourceEvidence = 'unresolved';
  if (change === 'missing-output') row.result!.snapshot.artifactRefs = [f.returned.dataRef];
  if (row.submit.operationOrCode.kind !== 'operation') throw Error('fixture operation');
  if (change === 'wrong-operation') row.submit.operationOrCode.name = 'gh_save_document_as';
  if (change === 'unbound-generation') delete row.submit.operationOrCode.expectedGeneration;
  f.store.put('execution', f.returned.executionId, row);
  assert.throws(() => f.returns.publish(actor, f.initial.module.moduleId, f.request));
  assert.equal(f.modules.latest(actor, f.initial.module.moduleId).module.revision, 0); assert.equal(f.store.all('design_native_module_return').length, 0);
});

test('native return detects altered snapshot bytes and rolls back module/version writes with the receipt', async t => {
  const f = await fixture(t), id = f.initial.module.moduleId;
  const put = f.store.put.bind(f.store);
  f.store.put = (bucket, key, value) => { if (bucket === 'design_native_module_return') throw Error('simulated receipt failure'); put(bucket, key, value); };
  try { assert.throws(() => f.returns.publish(actor, id, f.request), /simulated receipt failure/); }
  finally { f.store.put = put; }
  assert.deepEqual(f.modules.latest(actor, id), f.initial); assert.equal(f.store.all('design_module_version').length, 1);
  writeFileSync(f.artifacts.path(f.returned.ref), 'changed');
  assert.throws(() => f.returns.publish(actor, id, f.request), denied('native_snapshot_bytes_changed'));
  assert.equal(f.modules.latest(actor, id).module.revision, 0);
});

for (const field of ['DocumentId', 'ContentHash', 'ByteLength', 'Format', 'SourceModified', 'ObjectCount', 'not-json'] as const) test(`native return rejects contradictory ${field} metadata`, async t => {
  const f = await fixture(t), old = f.artifacts.get(f.returned.dataRef);
  const original = { DocumentId: target.documentId, ContentHash: f.artifacts.get(f.returned.ref).contentHash, ByteLength: f.artifacts.get(f.returned.ref).size, Format: 'gh', SourceModified: true, SourceEnabled: false, ObjectCount: 3 };
  const body = field === 'not-json' ? 'not json' : JSON.stringify({ ...original, [field]: field === 'DocumentId' ? randomUUID() : field === 'ContentHash' ? 'sha256:' + '0'.repeat(64) : field === 'ByteLength' ? original.ByteLength + 1 : field === 'Format' ? 'ghx' : field === 'ObjectCount' ? -1 : 'true' });
  const forged = f.artifacts.createManaged('project', f.returned.runId, 'contradictory.json', body, 'json', 'application/json');
  f.store.put('artifact', `${forged.artifactId}:${forged.version}`, { ...f.artifacts.get(forged), sourceExecutionId: f.returned.executionId });
  const row = f.store.require<ExecutionRecord>('execution', f.returned.executionId);
  row.result!.report!.dataArtifactRef = forged; row.snapshot.artifactRefs = [f.returned.ref, forged]; row.result!.snapshot.artifactRefs = row.snapshot.artifactRefs;
  f.store.put('execution', f.returned.executionId, row);
  assert.throws(() => f.returns.publish(actor, f.initial.module.moduleId, f.request), denied('native_snapshot_receipt_invalid'));
  assert.equal(f.modules.latest(actor, f.initial.module.moduleId).module.revision, 0);
  assert.equal(f.artifacts.get(f.returned.dataRef).contentHash, old.contentHash);
});

test('native return does not infer a baseline from filenames or accept a contradictory host target', async t => {
  const f = await fixture(t), id = f.initial.module.moduleId;
  const row = f.store.require<ExecutionRecord>('execution', f.returned.executionId);
  row.result!.report!.target = { ...target, documentId: randomUUID() };
  f.store.put('execution', f.returned.executionId, row);
  assert.throws(() => f.returns.publish(actor, id, f.request), denied('native_snapshot_receipt_invalid'));
  row.result!.report!.target = null; f.store.put('execution', f.returned.executionId, row);
  const original = f.artifacts.get(f.baseline.ref); const { sourceExecutionId: _source, ...unbound } = original;
  f.store.put('artifact', `${original.artifactId}:${original.version}`, unbound);
  assert.throws(() => f.returns.publish(actor, id, f.request), denied('native_return_baseline_unverified'));
});


test('native return refuses a mutated module baseline even when its source snapshot is valid', async t => {
  const f = await fixture(t), id = f.initial.module.moduleId;
  const version = structuredClone(f.initial.version); version.manifest.title = 'unexpected storage mutation';
  f.store.put('design_module_version', recordKey(id, 1), version);
  assert.equal(f.modules.read(actor, { moduleId: id, version: 1 }).manifest.title, 'unexpected storage mutation');
  assert.throws(() => f.returns.publish(actor, id, f.request), denied('native_return_baseline_invalid'));
  assert.equal(f.modules.latest(actor, id).module.revision, 0);
});


test('native publication replay survives a closed database and preserves its original receipt after later versions', async t => {
  const f = await fixture(t), id = f.initial.module.moduleId;
  const receipt = f.returns.publish(actor, id, f.request);
  f.modules.update(actor, id, 1, { ...receipt.version.manifest, title: 'Later cloud version' });
  f.store.close();
  const reopened = new Store(f.directory, false); f.stores.push(reopened);
  const auth = new Auth(reopened, structuredClone(f.auth.accounts));
  const artifacts = new Artifacts(reopened, auth, 'http://localhost', () => {});
  const modules = new DesignModules(reopened, (user, project) => auth.authorize(user, project), artifacts);
  const returns = new NativeModuleReturns(reopened, modules, artifacts);
  assert.deepEqual(returns.publish(actor, id, f.request), receipt);
  assert.deepEqual(modules.latest(actor, id).module.versions, [1, 2, 3]);
  assert.deepEqual(modules.read(actor, { moduleId: id, version: 1 }), f.initial.version);
  assert.equal(reopened.all('design_native_module_return').length, 1);
  assert.equal(reopened.all('execution').length, 2);
  auth.accounts[0]!.projectIds = [];
  assert.throws(() => returns.publish(actor, id, f.request), denied('project_forbidden'));
});

test('native origin preserves historical identity while reporting the current cloud revision without dispatch', async t => {
  const f = await fixture(t), id = f.initial.module.moduleId;
  const origin = f.returns.origin(actor, id, 1);
  assert.deepEqual(origin.moduleRef, { moduleId: id, version: 1 });
  assert.deepEqual(origin.snapshotRef, f.baseline.ref); assert.deepEqual(origin.sourceTarget, target);
  assert.equal(origin.generation, 3); assert.equal(origin.moduleRevision, 0); assert.equal(origin.currentVersion, 1);
  const published = f.returns.publish(actor, id, f.request);
  const historical = f.returns.origin(actor, id, 1);
  assert.deepEqual(historical.snapshotRef, f.baseline.ref); assert.equal(historical.currentVersion, 2); assert.equal(historical.moduleRevision, 1);
  assert.deepEqual(f.returns.origin(actor, id, 2).snapshotRef, published.snapshotRef);
  assert.equal(f.store.all('execution').length, 2);
  f.auth.accounts[0]!.projectIds = [];
  assert.throws(() => f.returns.origin(actor, id, 1), denied('project_forbidden'));
});

test('first native module creation verifies its source, is atomic and replays without duplicating modules', async t => {
  const f = await fixture(t);
  const request = { clientRequestId: 'first-native-module', title: 'Captured facade', executionId: f.returned.executionId, snapshotRef: f.returned.ref };
  const before = f.store.all('design_module').length;
  const result = f.returns.create(actor, 'project', request);
  assert.equal(result.version.version, 1); assert.equal(result.version.manifest.kind, 'gh_definition');
  assert.equal(result.version.manifest.environment.runtimeVersion, 'unverified'); assert.equal(result.version.manifest.effects, 'unknown');
  assert.deepEqual(result.version.manifest.files[0]!.artifactRef, f.returned.ref);
  assert.deepEqual(f.returns.origin(actor, result.module.moduleId, 1).sourceTarget, target);
  assert.deepEqual(f.returns.create(actor, 'project', request), result);
  assert.equal(f.store.all('design_module').length, before + 1); assert.equal(f.store.all('execution').length, 2);
  assert.equal(f.modules.availability(actor, { moduleId: result.module.moduleId, version: 1 }).runnable, false);
  assert.throws(() => f.returns.create(actor, 'project', { ...request, title: 'Different intent' }), denied('native_create_request_conflict'));
  f.auth.accounts[0]!.projectIds = [];
  assert.throws(() => f.returns.create(actor, 'project', request), denied('project_forbidden'));
});

test('first native module creation rolls back with its receipt and refuses another producer principal', async t => {
  const f = await fixture(t), before = f.store.all('design_module').length;
  const request = { clientRequestId: 'native-rollback', title: 'Native', executionId: f.returned.executionId, snapshotRef: f.returned.ref };
  const put = f.store.put.bind(f.store);
  f.store.put = (bucket, key, value) => { if (bucket === 'design_native_module_create') throw Error('creation receipt failed'); put(bucket, key, value); };
  try { assert.throws(() => f.returns.create(actor, 'project', request), /creation receipt failed/); } finally { f.store.put = put; }
  assert.equal(f.store.all('design_module').length, before); assert.equal(f.store.all('design_module_version').length, before);
  const peer = await f.capture({ owner: 'peer' });
  assert.throws(() => f.returns.create(actor, 'project', { ...request, executionId: peer.executionId, snapshotRef: peer.ref }), denied('native_return_owner_required'));
  assert.equal(f.store.all('design_module').length, before);
});
