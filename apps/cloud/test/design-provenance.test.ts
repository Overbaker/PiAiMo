// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, copyFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Actor } from '../src/auth.js';
import { Auth } from '../src/auth.js';
import { Artifacts } from '../src/artifacts.js';
import { Store, CloudError } from '../src/store.js';
import { DesignResourceGraph } from '../src/design-workflows/resource-graph.js';
import type { ExecutionRecord } from '../src/records.js';

const actor: Actor = { kind: 'user', principalId: 'owner', sessionId: 'session', csrfToken: 'csrf' };
const denied = (code: string) => (error: unknown) => error instanceof CloudError && error.error.code === code;
function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'aimo-provenance-')), store = new Store(directory, true);
  const auth = new Auth(store, [{ principalId: 'owner', accountName: 'owner', displayName: 'Owner', projectIds: ['project'], google: { subject: 'owner' } }]);
  const artifacts = new Artifacts(store, auth, 'http://localhost', () => {});
  const graph = new DesignResourceGraph(store, (user, project) => auth.authorize(user, project), artifacts);
  const input = artifacts.createManaged('project', 'source', 'source.cs', 'source bytes', 'code', 'text/plain');
  const output = artifacts.createManaged('project', 'run', 'result.json', 'result bytes', 'json', 'application/json');
  store.put('artifact', `${output.artifactId}:1`, { ...artifacts.get(output), sourceExecutionId: 'execution' });
  const next = (ref: typeof input) => { const changed = { ...ref, version: 2 }; copyFileSync(artifacts.path(ref), artifacts.path(changed)); store.put('artifact', `${ref.artifactId}:2`, { ...artifacts.get(ref), version: 2 }); return changed; };
  graph.create(actor, 'project', 'artifact', 'Source', 'source-view', input);
  graph.create(actor, 'project', 'artifact', 'Output', 'output-view', output);
  graph.create(actor, 'project', 'artifact', 'Source v2', 'source-v2', next(input));
  graph.create(actor, 'project', 'artifact', 'Output v2', 'output-v2', next(output));
  const snapshot = { executionId: 'execution', routerRunId: randomUUID(), revision: 1, dispatchState: 'terminal', outcome: 'succeeded', resultCompleteness: 'complete', cancelState: 'none', targetObservation: { state: 'available', observedAt: new Date().toISOString() }, artifactRefs: [output] };
  store.put('execution', 'execution', { sent: true, submit: { executionId: 'execution', projectId: 'project', runId: 'run', operationOrCode: { kind: 'operation', name: 'fixture', version: '1', parameters: {} }, inputBindings: [{ artifactRef: input }] }, snapshot, result: { snapshot, sourceEvidence: 'router_response', report: null } });
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { store, auth, artifacts, graph, input, output };
}

test('provenance resolves resource wrappers to exact artifact versions and stays read-only', t => {
  const f = fixture(t);
  const relation = f.graph.recordProvenance(actor, 'project', 'source-view', 'output-view', 'execution');
  assert.equal(relation.kind, 'derived_from'); assert.equal(relation.owner, 'ledger');
  assert.deepEqual(f.graph.recordProvenance(actor, 'project', 'source-view', 'output-view', 'execution'), relation);
  assert.throws(() => f.graph.remove(actor, 'project', relation.relationId, 0), denied('relation_forbidden'));
  assert.throws(() => f.graph.recordProvenance(actor, 'project', 'source-v2', 'output-view', 'execution'), denied('provenance_evidence_required'));
  assert.throws(() => f.graph.recordProvenance(actor, 'project', 'source-view', 'output-v2', 'execution'), denied('provenance_evidence_required'));
  assert.equal(f.graph.list(actor, 'project').relations.length, 1);
});

test('code artifacts are genuine execution inputs even when they are not file-slot bindings', t => {
  const f = fixture(t), row = f.store.require<ExecutionRecord>('execution', 'execution');
  row.submit.inputBindings = []; row.submit.operationOrCode = { kind: 'code', lane: 'CSharpCode', codeArtifactRef: f.input };
  f.store.put('execution', 'execution', row);
  assert.equal(f.graph.recordProvenance(actor, 'project', 'source-view', 'output-view', 'execution').owner, 'ledger');
});

for (const mode of ['unknown', 'incomplete', 'wrong-producer', 'unresolved', 'wrong-result-version', 'wrong-router-run'] as const) test(`provenance refuses ${mode} evidence`, t => {
  const f = fixture(t), row = f.store.require<ExecutionRecord>('execution', 'execution');
  if (mode === 'unknown') row.snapshot.dispatchState = 'observed_running';
  if (mode === 'incomplete') row.snapshot.resultCompleteness = 'incomplete';
  if (mode === 'unresolved') row.result!.sourceEvidence = 'unresolved';
  if (mode === 'wrong-router-run') row.result!.snapshot.routerRunId = randomUUID();
  if (mode === 'wrong-result-version') row.result!.snapshot.artifactRefs = [{ ...f.output, version: 2 }];
  if (mode === 'wrong-producer') f.store.put('artifact', `${f.output.artifactId}:1`, { ...f.artifacts.get(f.output), sourceExecutionId: 'other' });
  f.store.put('execution', 'execution', row);
  assert.throws(() => f.graph.recordProvenance(actor, 'project', 'source-view', 'output-view', 'execution'), denied('provenance_evidence_required'));
  assert.equal(f.graph.list(actor, 'project').relations.length, 0);
});

test('resource graph automatically materializes only exact ledger provenance and does not duplicate it', t => {
  const f = fixture(t);
  assert.equal(f.store.all('design_graph_relation').length, 0);
  const first = f.graph.list(actor, 'project');
  assert.equal(first.relations.length, 1);
  assert.equal(first.relations[0].sourceResourceId, 'source-view');
  assert.equal(first.relations[0].targetResourceId, 'output-view');
  assert.equal(first.relations[0].owner, 'ledger');
  assert.deepEqual(f.graph.list(actor, 'project').relations, first.relations);
  assert.equal(f.store.all('design_graph_relation').length, 1);
});

test('automatic provenance waits for complete evidence and survives resource metadata changes', t => {
  const f = fixture(t), complete = f.store.require<ExecutionRecord>('execution', 'execution');
  const pending = structuredClone(complete); pending.snapshot.resultCompleteness = 'incomplete';
  f.store.put('execution', 'execution', pending);
  assert.equal(f.graph.list(actor, 'project').relations.length, 0);
  f.graph.copy(actor, 'output-view', { clientRequestId: randomUUID(), expectedRevision: 0, title: 'Copied output' });
  f.graph.mutate(actor, 'source-view', { clientRequestId: randomUUID(), expectedRevision: 0, action: 'rename', title: 'Renamed source' });
  f.graph.mutate(actor, 'output-view', { clientRequestId: randomUUID(), expectedRevision: 0, action: 'trash' });
  f.store.put('execution', 'execution', complete);
  const projected = f.graph.list(actor, 'project');
  assert.equal(projected.relations.length, 1, 'project copies must not become execution outputs');
  assert.equal(projected.relations[0].sourceResourceId, 'source-view');
  assert.equal(projected.relations[0].targetResourceId, 'output-view');
  f.graph.mutate(actor, 'output-view', { clientRequestId: randomUUID(), expectedRevision: 1, action: 'restore' });
  assert.deepEqual(f.graph.list(actor, 'project').relations, projected.relations);
});

test('unauthorized graph reads do not materialize provenance', t => {
  const f = fixture(t);
  assert.throws(() => f.graph.list({ ...actor, principalId: 'outsider' }, 'project'));
  assert.equal(f.store.all('design_graph_relation').length, 0);
});

test('provenance discovers unwrapped artifacts only after evidence validates', t => {
  const f = fixture(t);
  for (const resource of f.graph.list(actor, 'project').resources) f.store.delete('design_resource', resource.resourceId);
  for (const relation of f.store.all<{ relationId: string }>('design_graph_relation')) f.store.delete('design_graph_relation', relation.relationId);
  const complete = f.store.require<ExecutionRecord>('execution', 'execution');
  const pending = structuredClone(complete); pending.snapshot.resultCompleteness = 'incomplete';
  f.store.put('execution', 'execution', pending);
  assert.deepEqual(f.graph.list(actor, 'project'), { resources: [], relations: [] });
  assert.equal(f.store.all('design_resource').length, 0);
  f.store.put('execution', 'execution', complete);
  const graph = f.graph.list(actor, 'project');
  assert.equal(graph.resources.length, 2);
  assert.equal(graph.relations.length, 1);
  const source = graph.resources.find(resource => resource.resourceId === graph.relations[0].sourceResourceId)!;
  const target = graph.resources.find(resource => resource.resourceId === graph.relations[0].targetResourceId)!;
  assert.deepEqual(source.artifactRef, f.input);
  assert.deepEqual(target.artifactRef, f.output);
  assert.deepEqual(f.graph.list(actor, 'project'), graph);
});

test('automatic provenance projects 500 outputs and 1000 exact input links without duplicate resources', t => {
  const f = fixture(t), row = f.store.require<ExecutionRecord>('execution', 'execution');
  for (const resource of f.store.all<{ resourceId: string }>('design_resource')) f.store.delete('design_resource', resource.resourceId);
  row.submit.inputBindings.push({ artifactRef: { ...f.input, version: 2 } } as typeof row.submit.inputBindings[number]);
  const outputs = Array.from({ length: 500 }, (_, index) => {
    const ref = f.artifacts.createManaged('project', 'run', `analysis-${index}.json`, '{}', 'json', 'application/json');
    f.store.put('artifact', `${ref.artifactId}:${ref.version}`, { ...f.artifacts.get(ref), sourceExecutionId: 'execution' });
    return ref;
  });
  row.snapshot.artifactRefs = outputs; row.result!.snapshot.artifactRefs = outputs;
  f.store.put('execution', 'execution', row);
  const start = performance.now(), first = f.graph.list(actor, 'project'), cold = performance.now() - start;
  assert.equal(first.resources.length, 502);
  assert.equal(first.relations.length, 1000);
  const warmStart = performance.now(), second = f.graph.list(actor, 'project'), warm = performance.now() - warmStart;
  assert.deepEqual(second, first);
  t.diagnostic(`500 outputs / 1000 provenance links: first ${cold.toFixed(1)} ms; repeat ${warm.toFixed(1)} ms`);
});

test('execution evidence reuse ends at the current graph read', t => {
  const f = fixture(t);
  assert.equal(f.graph.list(actor, 'project').relations.length, 1);
  const extra = f.artifacts.createManaged('project', 'run', 'new-output.json', '{}', 'json', 'application/json');
  f.store.put('artifact', `${extra.artifactId}:${extra.version}`, { ...f.artifacts.get(extra), sourceExecutionId: 'execution' });
  const row = f.store.require<ExecutionRecord>('execution', 'execution');
  row.snapshot.artifactRefs.push(extra); row.result!.snapshot.artifactRefs.push(extra);
  row.snapshot.resultCompleteness = 'incomplete';
  f.store.put('execution', 'execution', row);
  const pending = f.graph.list(actor, 'project');
  assert.equal(pending.relations.length, 1);
  assert.equal(pending.resources.some(resource => resource.artifactRef?.artifactId === extra.artifactId), false);
  row.snapshot.resultCompleteness = 'complete'; f.store.put('execution', 'execution', row);
  assert.equal(f.graph.list(actor, 'project').relations.length, 2);
});


test('artifact authorization cache does not hide missing content on the next read', t => {
  const f = fixture(t);
  assert.equal(f.graph.list(actor, 'project').relations.length, 1);
  unlinkSync(f.artifacts.path(f.input));
  assert.throws(() => f.graph.list(actor, 'project'), denied('artifact_missing'));
});

test('batch provenance rolls back resources and relations when post-write admission fails', t => {
  const f = fixture(t);
  for (const resource of f.store.all<{ resourceId: string }>('design_resource')) f.store.delete('design_resource', resource.resourceId);
  const original = f.store.admit.bind(f.store); let checks = 0;
  const admission = t.mock.method(f.store, 'admit', () => {
    if (++checks === 2) throw new CloudError(507, 'storage_capacity', 'storage', 'Injected post-write capacity failure');
    original();
  });
  assert.throws(() => f.graph.list(actor, 'project'), denied('storage_capacity'));
  assert.equal(checks, 2);
  assert.equal(f.store.all('design_resource').length, 0);
  assert.equal(f.store.all('design_graph_relation').length, 0);
  admission.mock.restore();
  const recovered = f.graph.list(actor, 'project');
  assert.equal(recovered.resources.length, 2);
  assert.equal(recovered.relations.length, 1);
});

test('device-path file resources carry the server availability reason codes, following the device state', t => {
  const f = fixture(t); let online = false;
  const graph = new DesignResourceGraph(f.store, (user, project) => f.auth.authorize(user, project), f.artifacts, { deviceOnline: () => online, document: () => ({ observed: false }) });
  const at = new Date().toISOString();
  f.store.put('design_resource', 'path-file', { resourceId: 'path-file', projectId: 'project', kind: 'file', title: 'Facade.gh', revision: 0, createdAt: at, updatedAt: at, location: { deviceId: 'device', path: 'C:\\Projects\\Facade.gh' } });
  f.store.put('design_resource', 'uploaded-file', { resourceId: 'uploaded-file', projectId: 'project', kind: 'file', title: 'source.cs', revision: 0, createdAt: at, updatedAt: at, location: { upload: f.input } });
  const read = (id: string) => graph.list(actor, 'project').resources.find(value => value.resourceId === id)!;
  assert.deepEqual([read('path-file').availability, read('path-file').availabilityReasons], ['unavailable', ['source_device_offline', 'source_unverified', 'source_read_deferred']]);
  online = true;
  assert.deepEqual([read('path-file').availability, read('path-file').availabilityReasons], ['available', ['source_unverified', 'source_read_deferred']]);
  assert.deepEqual([read('uploaded-file').availability, read('uploaded-file').availabilityReasons], ['available', []]);
  assert.equal(read('source-view').availabilityReasons, undefined);
});
